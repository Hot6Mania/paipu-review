/**
 * Interactive In-Site Table Mat Image Cropper Modal.
 * Lets users drag-pan, zoom (slider / mouse wheel), and pick aspect ratio
 * (`1:1` 3D mat / `4:3` tabletop / `16:9` wide) with a subtle center-console framing guide.
 */

import {
  addCustomMatImage,
  deleteCustomMatImage,
  listCustomMatImages,
  updateCustomMatImage,
  type LocalCustomMatItem,
} from '../storage/customMatLibrary.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';

export interface CropSourceRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * Pure, bounds-safe calculation of the source rectangle in image pixel space
 * for a given crop aspect ratio, zoom (>= 1), and normalized pan offset (-1..+1).
 */
export function computeCropSourceRect(
  imgW: number,
  imgH: number,
  aspectW: number,
  aspectH: number,
  zoom: number,
  panX: number,
  panY: number,
): CropSourceRect {
  const safeImgW = Math.max(1, imgW);
  const safeImgH = Math.max(1, imgH);
  const targetRatio = Math.max(0.25, aspectW / Math.max(0.01, aspectH));
  const imgRatio = safeImgW / safeImgH;

  // Base cover crop (zoom = 1) is the largest centered rectangle of `targetRatio` inside the image
  let baseW = safeImgW;
  let baseH = safeImgH;
  if (imgRatio > targetRatio) {
    baseH = safeImgH;
    baseW = safeImgH * targetRatio;
  } else {
    baseW = safeImgW;
    baseH = safeImgW / targetRatio;
  }

  const z = Math.max(1, Math.min(5, zoom));
  const sw = Math.min(safeImgW, baseW / z);
  const sh = Math.min(safeImgH, baseH / z);

  const maxOffsetX = Math.max(0, (safeImgW - sw) * 0.5);
  const maxOffsetY = Math.max(0, (safeImgH - sh) * 0.5);
  const cx = safeImgW * 0.5 + Math.max(-1, Math.min(1, panX)) * maxOffsetX;
  const cy = safeImgH * 0.5 + Math.max(-1, Math.min(1, panY)) * maxOffsetY;

  const sx = Math.max(0, Math.min(safeImgW - sw, cx - sw * 0.5));
  const sy = Math.max(0, Math.min(safeImgH - sh, cy - sh * 0.5));
  return { sx, sy, sw, sh };
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지를 읽을 수 없습니다.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('지원하지 않는 이미지 형식입니다.'));
      img.onload = () => resolve(img);
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

const ASPECT_PRESETS: Array<{ id: string; label: string; w: number; h: number }> = [
  { id: '1:1', label: '1:1 (3D 탁자 추천)', w: 1, h: 1 },
  { id: '4:3', label: '4:3 (표준)', w: 4, h: 3 },
  { id: '16:9', label: '16:9 (와이드)', w: 16, h: 9 },
];

export async function openMatImageCropperModal(file: File): Promise<string | null> {
  const img = await loadImageFromFile(file);

  return new Promise<string | null>((resolve) => {
    document.getElementById('pr-mat-crop-overlay')?.remove();

    let aspectIdx = 0; // default 1:1 (crisp on 3D square felt & 2D cover)
    let zoom = 1;
    let panX = 0; // -1..+1
    let panY = 0; // -1..+1
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let startPanX = 0;
    let startPanY = 0;

    const overlay = document.createElement('div');
    overlay.id = 'pr-mat-crop-overlay';
    overlay.className = 'pr-mat-crop-overlay';
    overlay.innerHTML = `
      <div class="pr-mat-crop-dialog" role="dialog" aria-modal="true" aria-label="탁자 이미지 영역 자르기">
        <div class="pr-mat-crop-head">
          <h3>탁자 이미지 영역 선택</h3>
          <button type="button" class="pr-btn pr-btn-sm" data-crop-act="cancel">닫기</button>
        </div>
        <div class="pr-mat-crop-presets">
          ${ASPECT_PRESETS.map(
            (p, idx) =>
              `<button type="button" class="pr-btn pr-btn-xs${idx === 0 ? ' pr-btn-primary' : ''}" data-crop-aspect="${idx}">${p.label}</button>`,
          ).join('')}
          <span class="pr-mat-crop-hint">드래그로 위치 이동 · 휠/슬라이더로 확대</span>
        </div>
        <div class="pr-mat-crop-stage">
          <canvas class="pr-mat-crop-canvas" width="520" height="360"></canvas>
        </div>
        <div class="pr-mat-crop-zoom-row">
          <span>확대</span>
          <input type="range" class="pr-mat-crop-zoom" min="1" max="4" step="0.02" value="1" />
          <b class="pr-mat-crop-zoom-val">1.00×</b>
          <button type="button" class="pr-btn pr-btn-xs" data-crop-act="reset">초기화</button>
        </div>
        <div class="pr-mat-crop-acts">
          <button type="button" class="pr-btn" data-crop-act="cancel">취소</button>
          <button type="button" class="pr-btn pr-btn-primary" data-crop-act="apply">이 영역으로 적용</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    translateDomTree(overlay, getSavedLang());

    const canvas = overlay.querySelector<HTMLCanvasElement>('.pr-mat-crop-canvas')!;
    const zoomInput = overlay.querySelector<HTMLInputElement>('.pr-mat-crop-zoom')!;
    const zoomValEl = overlay.querySelector<HTMLElement>('.pr-mat-crop-zoom-val')!;
    const ctx = canvas.getContext('2d')!;

    const getBoxRect = () => {
      const cw = canvas.width;
      const ch = canvas.height;
      const pad = 26;
      const maxW = cw - pad * 2;
      const maxH = ch - pad * 2;
      const asp = ASPECT_PRESETS[aspectIdx];
      const r = asp.w / asp.h;
      let bw = maxW;
      let bh = bw / r;
      if (bh > maxH) {
        bh = maxH;
        bw = bh * r;
      }
      return { x: (cw - bw) * 0.5, y: (ch - bh) * 0.5, w: bw, h: bh };
    };

    const draw = () => {
      const cw = canvas.width;
      const ch = canvas.height;
      const box = getBoxRect();
      const asp = ASPECT_PRESETS[aspectIdx];
      const src = computeCropSourceRect(img.naturalWidth || img.width, img.naturalHeight || img.height, asp.w, asp.h, zoom, panX, panY);

      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = '#0e131f';
      ctx.fillRect(0, 0, cw, ch);

      // Compute full image draw rect aligned to the crop box so outside area shows dimmed context!
      const scale = box.w / src.sw;
      const fullW = (img.naturalWidth || img.width) * scale;
      const fullH = (img.naturalHeight || img.height) * scale;
      const imgDrawX = box.x - src.sx * scale;
      const imgDrawY = box.y - src.sy * scale;

      // Dimmed full image outside crop box
      ctx.save();
      ctx.globalAlpha = 0.32;
      ctx.drawImage(img, imgDrawX, imgDrawY, fullW, fullH);
      ctx.restore();

      // Bright sharp image strictly inside crop window
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.drawImage(img, imgDrawX, imgDrawY, fullW, fullH);

      // Subtle rule-of-thirds + center-console guide
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 1;
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(box.x + (box.w * i) / 3, box.y);
        ctx.lineTo(box.x + (box.w * i) / 3, box.y + box.h);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(box.x, box.y + (box.h * i) / 3);
        ctx.lineTo(box.x + box.w, box.y + (box.h * i) / 3);
        ctx.stroke();
      }
      // Subtle center-compass guide square (~26% width)
      const cs = Math.min(box.w, box.h) * 0.26;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.58)';
      ctx.strokeRect(box.x + (box.w - cs) * 0.5, box.y + (box.h - cs) * 0.5, cs, cs);
      ctx.setLineDash([]);
      ctx.restore();

      // Crisp crop frame border + corner handles
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      const cl = 14;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      for (const [cx0, cy0, dx, dy] of [
        [box.x, box.y, 1, 1],
        [box.x + box.w, box.y, -1, 1],
        [box.x, box.y + box.h, 1, -1],
        [box.x + box.w, box.y + box.h, -1, -1],
      ]) {
        ctx.beginPath();
        ctx.moveTo(cx0 + dx * cl, cy0);
        ctx.lineTo(cx0, cy0);
        ctx.lineTo(cx0, cy0 + dy * cl);
        ctx.stroke();
      }
    };

    const cleanup = (result: string | null) => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      overlay.remove();
      resolve(result);
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cleanup(null);
    };
    const onMove = (ev: PointerEvent) => {
      if (!dragging) return;
      const rect = canvas.getBoundingClientRect();
      const box = getBoxRect();
      const asp = ASPECT_PRESETS[aspectIdx];
      const imgW = img.naturalWidth || img.width;
      const imgH = img.naturalHeight || img.height;
      const src = computeCropSourceRect(imgW, imgH, asp.w, asp.h, zoom, 0, 0);
      const scale = (box.w * (rect.width / canvas.width)) / src.sw;
      const maxOffX = Math.max(0, (imgW - src.sw) * 0.5);
      const maxOffY = Math.max(0, (imgH - src.sh) * 0.5);
      const dxPx = ev.clientX - dragStartX;
      const dyPx = ev.clientY - dragStartY;
      if (maxOffX > 0.5) {
        panX = Math.max(-1, Math.min(1, startPanX - dxPx / (scale * maxOffX)));
      }
      if (maxOffY > 0.5) {
        panY = Math.max(-1, Math.min(1, startPanY - dyPx / (scale * maxOffY)));
      }
      draw();
    };
    const onUp = () => {
      dragging = false;
      canvas.style.cursor = 'grab';
    };

    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', (ev) => {
      dragging = true;
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      startPanX = panX;
      startPanY = panY;
      canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const delta = ev.deltaY < 0 ? 0.14 : -0.14;
        zoom = Math.max(1, Math.min(4, +(zoom + delta).toFixed(2)));
        zoomInput.value = String(zoom);
        zoomValEl.textContent = `${zoom.toFixed(2)}×`;
        draw();
      },
      { passive: false },
    );

    zoomInput.addEventListener('input', () => {
      zoom = Number(zoomInput.value) || 1;
      zoomValEl.textContent = `${zoom.toFixed(2)}×`;
      draw();
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-crop-aspect]').forEach((btn) =>
      btn.addEventListener('click', () => {
        aspectIdx = Number(btn.dataset.cropAspect) || 0;
        overlay.querySelectorAll<HTMLButtonElement>('[data-crop-aspect]').forEach((b) =>
          b.classList.toggle('pr-btn-primary', Number(b.dataset.cropAspect) === aspectIdx),
        );
        draw();
      }),
    );

    overlay.querySelectorAll<HTMLButtonElement>('[data-crop-act]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const act = btn.dataset.cropAct;
        if (act === 'cancel') {
          cleanup(null);
        } else if (act === 'reset') {
          zoom = 1;
          panX = 0;
          panY = 0;
          zoomInput.value = '1';
          zoomValEl.textContent = '1.00×';
          draw();
        } else if (act === 'apply') {
          const asp = ASPECT_PRESETS[aspectIdx];
          const src = computeCropSourceRect(
            img.naturalWidth || img.width,
            img.naturalHeight || img.height,
            asp.w,
            asp.h,
            zoom,
            panX,
            panY,
          );
          const maxOut = 800;
          const outScale = Math.min(1, maxOut / Math.max(src.sw, src.sh));
          const outW = Math.max(128, Math.round(src.sw * outScale));
          const outH = Math.max(128, Math.round(src.sh * outScale));
          const outCv = document.createElement('canvas');
          outCv.width = outW;
          outCv.height = outH;
          const outCtx = outCv.getContext('2d');
          if (outCtx) {
            outCtx.imageSmoothingEnabled = true;
            outCtx.imageSmoothingQuality = 'high';
            outCtx.drawImage(img, src.sx, src.sy, src.sw, src.sh, 0, 0, outW, outH);
            cleanup(outCv.toDataURL('image/jpeg', 0.86));
          } else {
            cleanup(null);
          }
        }
      }),
    );

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) cleanup(null);
    });
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    draw();
  });
}

/**
 * Extracts a harmonious representative hex color (`#rrggbb`) from a custom mat image DataURL
 * using a tiny 24x24 offscreen canvas (slightly chroma-weighted so vibrant tones aren't washed out).
 */
export function extractImageDominantColor(dataUrl: string): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl || typeof document === 'undefined') {
      resolve('');
      return;
    }
    const img = new Image();
    img.onerror = () => resolve('');
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = 24;
        cv.height = 24;
        const ctx = cv.getContext('2d');
        if (!ctx) {
          resolve('');
          return;
        }
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let wSum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 32) continue;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const maxC = Math.max(r, g, b);
          const minC = Math.min(r, g, b);
          const chroma = (maxC - minC) / 255;
          // Mild chroma boost so dominant color character comes through cleanly
          const w = 1 + chroma * 1.6;
          rSum += r * w;
          gSum += g * w;
          bSum += b * w;
          wSum += w;
        }
        if (wSum <= 0) {
          resolve('');
          return;
        }
        const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
        resolve(`#${hex(rSum / wSum)}${hex(gSum / wSum)}${hex(bSum / wSum)}`);
      } catch {
        resolve('');
      }
    };
    img.src = dataUrl;
  });
}

function escHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface CustomMatLibraryModalOptions {
  activeId: string;
  onSelect: (item: LocalCustomMatItem | null, allItems: LocalCustomMatItem[]) => void;
  onLibraryChange?: (allItems: LocalCustomMatItem[]) => void;
}

/**
 * Interactive Local Custom Table Mat Image Manager Modal (100% browser-local IndexedDB, zero server upload).
 * Lets users add new cropped images, switch between saved images with 1 click, rename, or delete.
 */
export async function openCustomMatLibraryModal(opts: CustomMatLibraryModalOptions): Promise<void> {
  document.getElementById('pr-mat-lib-overlay')?.remove();

  let items = await listCustomMatImages();
  let currentActiveId = opts.activeId;

  const overlay = document.createElement('div');
  overlay.id = 'pr-mat-lib-overlay';
  overlay.className = 'pr-mat-crop-overlay';

  const close = () => {
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') close();
  };

  const renderModal = () => {
    overlay.innerHTML = `
      <div class="pr-mat-crop-dialog pr-mat-lib-dialog" role="dialog" aria-modal="true" aria-label="내 탁자 이미지 관리">
        <div class="pr-mat-crop-head">
          <div>
            <h3>내 탁자 이미지 관리</h3>
            <span class="pr-mat-lib-sub">이미지는 이 기기에만 저장되며 외부로 전송되지 않습니다 · 총 ${items.length}개</span>
          </div>
          <button type="button" class="pr-btn pr-btn-sm" data-lib-act="close">닫기</button>
        </div>
        <div class="pr-mat-lib-toolbar">
          <label class="pr-btn pr-btn-sm pr-btn-primary pr-mat-lib-add-lbl">
            <input type="file" accept="image/*" class="pr-play-file-input" data-lib-upload="1" />
            <span>+ 새 이미지 등록</span>
          </label>
          ${
            currentActiveId
              ? `<button type="button" class="pr-btn pr-btn-sm" data-lib-act="clear-active">이미지 적용 해제 (기본 색상)</button>`
              : ''
          }
        </div>
        <div class="pr-mat-lib-grid">
          ${
            items.length === 0
              ? `<div class="pr-mat-lib-empty">아직 등록된 탁자 이미지가 없습니다.<br/>상단의 <b>+ 새 이미지 등록</b>으로 원하는 이미지를 잘라 로컬에 보관해보세요.</div>`
              : items
                  .map((it) => {
                    const isOn = it.id === currentActiveId;
                    return `
                      <div class="pr-mat-lib-card${isOn ? ' is-active' : ''}" data-lib-card="${escHtml(it.id)}">
                        <button type="button" class="pr-mat-lib-thumb-btn" data-lib-select="${escHtml(it.id)}" title="${escHtml(it.name)} 적용">
                          <img class="pr-mat-lib-thumb" src="${escHtml(it.dataUrl)}" alt="${escHtml(it.name)}" />
                          ${isOn ? `<span class="pr-mat-lib-badge">사용 중</span>` : ''}
                        </button>
                        <div class="pr-mat-lib-meta">
                          <span class="pr-mat-lib-name" title="${escHtml(it.name)}">${escHtml(it.name)}</span>
                          <div class="pr-mat-lib-card-acts">
                            <button type="button" class="pr-btn pr-btn-xs${isOn ? ' pr-btn-primary' : ''}" data-lib-select="${escHtml(it.id)}">${isOn ? '적용됨' : '적용'}</button>
                            <button type="button" class="pr-btn pr-btn-xs" data-lib-rename="${escHtml(it.id)}" title="이름 변경">✎</button>
                            <button type="button" class="pr-btn pr-btn-xs pr-btn-danger" data-lib-del="${escHtml(it.id)}" title="삭제">삭제</button>
                          </div>
                        </div>
                      </div>
                    `;
                  })
                  .join('')
          }
        </div>
      </div>
    `;
    translateDomTree(overlay, getSavedLang());

    overlay.querySelector('[data-lib-act="close"]')?.addEventListener('click', close);
    overlay.querySelector('[data-lib-act="clear-active"]')?.addEventListener('click', () => {
      currentActiveId = '';
      opts.onSelect(null, items);
      renderModal();
    });
    overlay.querySelector<HTMLInputElement>('[data-lib-upload="1"]')?.addEventListener('change', async (ev) => {
      const inp = ev.currentTarget as HTMLInputElement;
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const url = await openMatImageCropperModal(f);
        if (!url) return;
        const avg = await extractImageDominantColor(url);
        const baseName = f.name.replace(/\.[^.]+$/, '').trim() || '내 탁자 이미지';
        const added = await addCustomMatImage({ name: baseName, dataUrl: url, avgColor: avg });
        items = await listCustomMatImages();
        currentActiveId = added.id;
        opts.onLibraryChange?.(items);
        opts.onSelect(added, items);
        renderModal();
      } catch {
        // ignore invalid image
      } finally {
        inp.value = '';
      }
    });
    overlay.querySelectorAll<HTMLButtonElement>('[data-lib-select]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const id = btn.dataset.libSelect || '';
        const found = items.find((x) => x.id === id) || null;
        if (!found) return;
        currentActiveId = found.id;
        opts.onSelect(found, items);
        renderModal();
      }),
    );
    overlay.querySelectorAll<HTMLButtonElement>('[data-lib-rename]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = btn.dataset.libRename || '';
        const found = items.find((x) => x.id === id);
        if (!found) return;
        const nextName = window.prompt('탁자 이미지 이름을 입력하세요:', found.name);
        if (!nextName || !nextName.trim()) return;
        await updateCustomMatImage(id, { name: nextName.trim() });
        items = await listCustomMatImages();
        opts.onLibraryChange?.(items);
        renderModal();
      }),
    );
    overlay.querySelectorAll<HTMLButtonElement>('[data-lib-del]').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = btn.dataset.libDel || '';
        await deleteCustomMatImage(id);
        items = await listCustomMatImages();
        const wasActive = currentActiveId === id;
        if (wasActive) currentActiveId = '';
        opts.onLibraryChange?.(items);
        if (wasActive) opts.onSelect(null, items);
        renderModal();
      }),
    );
  };

  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay) close();
  });
  window.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
  renderModal();
}
