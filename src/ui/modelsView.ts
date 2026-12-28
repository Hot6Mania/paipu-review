/**
 * Local Model Vault & Official Model Catalog view (`/models`), lazy-loaded on demand.
 */

import type { StoredModelMeta } from '../engines/types.ts';
import {
  OFFICIAL_MODEL_CATALOG,
  isCatalogModelInstalled,
  type CatalogModelEntry,
} from '../storage/modelCatalog.ts';
import {
  importAnyModelFiles,
  importMiaiModelFile,
  importPrismModelFiles,
  importPxrModelFile,
} from '../storage/modelVault.ts';
import {
  deleteVisionModel,
  downloadVisionModel,
  getVisionModelMeta,
  importVisionModelFile,
  VISION_YOLO_MODEL,
  type StoredVisionModelMeta,
  type VisionDownloadProgress,
} from '../storage/visionVault.ts';
import { esc, fmtBytes, fmtDate, SVG_DOWNLOAD, SVG_EXTERNAL, SVG_UPLOAD } from './uiUtils.ts';

export interface ModelManagerViewProps {
  root: HTMLElement;
  models: StoredModelMeta[];
  storageInfo: { backend: 'OPFS' | 'IndexedDB'; usageBytes: number; quotaBytes: number };
  modelBusy: boolean;
  modelError: string;
  downloadingId: string;
  batchDownloadTotal: number;
  batchDownloadIndex: number;
  renderDownloadProgressHtml: (entry: CatalogModelEntry) => string;
  onBackToReview: () => void;
  onImportFiles: (importer: () => Promise<StoredModelMeta[]>) => void;
  onDownloadCatalog: (entry: CatalogModelEntry) => void;
  onDownloadAllCatalog: (entries: readonly CatalogModelEntry[]) => void;
  onDeleteModel: (id: string) => void;
}

export function renderModelManagerView(props: ModelManagerViewProps): void {
  const {
    root,
    models,
    storageInfo,
    modelBusy,
    modelError,
    downloadingId,
    batchDownloadTotal,
    batchDownloadIndex,
  } = props;

  const usageTxt =
    storageInfo.quotaBytes > 0
      ? `${fmtBytes(storageInfo.usageBytes)} / ${fmtBytes(storageInfo.quotaBytes)}`
      : fmtBytes(storageInfo.usageBytes);

  const listHtml = models.length
    ? `<div class="pr-model-list is-compact">
        ${models
          .map(
            (m) => `
          <div class="pr-model-item">
            <div class="pr-model-item-top">
              <div>
                <div class="pr-model-badges-row">
                  <span class="pr-pill is-${m.engine}">${m.engine === 'prism' ? 'Prism' : m.engine === 'pxr' ? 'PxR' : 'Miai'}</span>
                  <span class="pr-pill is-${m.mode}">${m.mode.toUpperCase()}</span>
                  ${m.bots ? `<span class="pr-pill">${esc(m.bots.join('·'))}</span>` : ''}
                </div>
                <div class="pr-model-title">${esc(m.label)}</div>
              </div>
              <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-del-model="${esc(m.id)}">삭제</button>
            </div>
            <div class="pr-model-sub" title="${esc(`${m.fileName} · sha256:${m.sha256}`)}">
              ${fmtBytes(m.sizeBytes)} · ${fmtDate(m.uploadedAt)}
            </div>
          </div>
        `,
          )
          .join('')}
      </div>`
    : `<div class="pr-empty">등록된 로컬 모델이 없습니다.<br/>위 영역에서 공식 모델을 내려받거나 직접 올려주세요.</div>`;

  const catalogHtml = OFFICIAL_MODEL_CATALOG.map((entry) => {
    const installed = isCatalogModelInstalled(entry, models);
    const isDownloading = downloadingId === entry.id;
    return `
      <div class="pr-catalog-item${isDownloading ? ' is-downloading' : ''}">
        <div class="pr-catalog-head">
          <div class="pr-catalog-badges">
            <span class="pr-pill is-${entry.engine}">${entry.engine === 'prism' ? 'Prism' : entry.engine === 'pxr' ? 'PxR' : 'Miai'}</span>
            <span class="pr-pill is-${entry.mode}">${entry.mode.toUpperCase()}</span>
            ${entry.bots ? `<span class="pr-pill">${esc(entry.bots.join('·'))}</span>` : ''}
          </div>
          ${installed ? `<span class="pr-pill is-installed">설치됨</span>` : ''}
        </div>
        <div class="pr-catalog-title">${esc(entry.name)}</div>
        <div class="pr-catalog-desc">${esc(entry.description)}</div>
        ${isDownloading ? props.renderDownloadProgressHtml(entry) : ''}
        <div class="pr-catalog-foot">
          <span class="pr-catalog-meta" title="${esc(entry.repo)}">${esc(entry.sizeLabel)}</span>
          <div class="pr-catalog-actions">
            <button
              type="button"
              class="pr-btn pr-btn-sm ${installed ? '' : 'pr-btn-primary'}"
              data-dl-catalog="${esc(entry.id)}"
              ${modelBusy ? 'disabled' : ''}
            >
              ${SVG_DOWNLOAD}
              <span data-dl-btn-lbl="${esc(entry.id)}">${isDownloading ? '받는 중…' : installed ? '재설치' : '받기'}</span>
            </button>
            <a
              class="pr-icon-link"
              href="${esc(entry.downloadUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              title="GitHub에서 직접 받기"
              aria-label="GitHub에서 직접 받기"
            >
              ${SVG_EXTERNAL}
            </a>
          </div>
        </div>
      </div>
    `;
  }).join('');

  const missingCatalog = OFFICIAL_MODEL_CATALOG.filter((entry) => !isCatalogModelInstalled(entry, models));
  const missingTotalBytes = missingCatalog.reduce((sum, entry) => sum + entry.sizeBytes, 0);

  root.innerHTML = `
    <section class="pr-card pr-models-card">
      <div class="pr-card-head">
        <h2>공식 모델 바로 받기</h2>
        <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
          ${
            missingCatalog.length > 0 || batchDownloadTotal > 0
              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-dl-all-models" title="${esc(fmtBytes(missingTotalBytes))}" ${modelBusy ? 'disabled' : ''}>
                  ${SVG_DOWNLOAD}
                  <span>${
                    batchDownloadTotal > 0
                      ? `전부 받는 중 (${Math.min(batchDownloadIndex + 1, batchDownloadTotal)}/${batchDownloadTotal})…`
                      : `전부 받기 (${missingCatalog.length})`
                  }</span>
                </button>`
              : ''
          }
          <span class="pr-pill">${esc(storageInfo.backend)} · ${esc(usageTxt)}</span>
        </div>
      </div>
      <div class="pr-catalog-grid is-compact">${catalogHtml}</div>
      ${modelError ? `<div class="pr-error">${esc(modelError)}</div>` : ''}
    </section>

    <details class="pr-fold pr-model-upload-fold">
      <summary>직접 파일 올리기 (ZIP · safetensors · pt)</summary>
      <div class="pr-model-upload-body">
        <div class="pr-dropzone" id="pr-model-drop" tabindex="0" role="button">
          <div class="pr-dropzone-icon">${SVG_UPLOAD}</div>
          <div class="pr-dropzone-title">
            ${modelBusy && !downloadingId ? '모델 저장 중…' : '모델 파일을 끌어다 놓거나 아래 버튼으로 선택하세요'}
          </div>
          <div class="pr-dropzone-sub">
            <strong>Epsilon-Prism</strong> · <code>.zip</code> 또는 <code>model.json</code> + <code>weights.bin</code> 폴더<br />
            <strong>Miai</strong> · <code>.safetensors</code> 파일 · <strong>PxR</strong> · <code>.pt</code> 파일
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-prism-zip" ${modelBusy ? 'disabled' : ''}>
            Prism ZIP 등록
          </button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-pick-prism-dir" ${modelBusy ? 'disabled' : ''}>
            Prism 폴더 등록
          </button>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-miai-file" ${modelBusy ? 'disabled' : ''}>
            Miai 등록
          </button>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-pxr-file" ${modelBusy ? 'disabled' : ''}>
            PxR (.pt) 등록
          </button>
          <input type="file" id="pr-input-prism-zip" accept=".zip" multiple hidden />
          <input type="file" id="pr-input-prism-dir" webkitdirectory multiple hidden />
          <input type="file" id="pr-input-miai" accept=".safetensors,.mikiri" multiple hidden />
          <input type="file" id="pr-input-pxr" accept=".pt,.pth" multiple hidden />
        </div>

        <div class="pr-guide-box" style="margin-top:10px;padding:10px 12px;font-size:0.8rem">
          올린 모델과 내려받은 모델은 기기 내 브라우저 저장소에만 보관되며 외부 서버로 전송되지 않습니다.
        </div>
      </div>
    </details>

    <section class="pr-card pr-models-card" id="pr-vision-model-card">
      <div class="pr-card-head">
        <h2>사진 인식 모델 (오프라인 국면 제작)</h2>
        <span class="pr-pill" id="pr-vision-status-pill">확인 중…</span>
      </div>
      <div id="pr-vision-card-body"></div>
    </section>

    <section class="pr-card pr-models-card">
      <div class="pr-card-head">
        <h2>등록된 모델 · ${models.length}</h2>
        <button type="button" class="pr-btn pr-btn-sm" id="pr-back-to-review">복기 화면으로 →</button>
      </div>
      ${listHtml}
    </section>
  `;

  // Self-contained Vision ONNX model card (OPFS / IndexedDB)
  const visionBody = document.getElementById('pr-vision-card-body');
  const visionPill = document.getElementById('pr-vision-status-pill');
  if (visionBody && visionPill) {
    let visionBusy = false;
    let visionErr = '';
    let visionProg: VisionDownloadProgress | null = null;
    let visionMeta: StoredVisionModelMeta | null = null;

    const renderVisionSection = () => {
      if (!visionBody.isConnected) return;
      const installed = Boolean(visionMeta);
      visionPill.textContent = installed ? '설치됨' : '미설치';
      visionPill.className = `pr-pill${installed ? ' is-installed' : ''}`;
      const pct =
        visionProg && visionProg.total > 0
          ? Math.min(100, Math.round((visionProg.loaded / visionProg.total) * 100))
          : 0;
      const progHtml =
        visionBusy && visionProg
          ? `<div class="pr-dl-progress" style="margin-top:8px">
              <div class="pr-dl-progress-bar"><div class="pr-dl-progress-fill" style="width:${pct}%"></div></div>
              <div class="pr-dl-progress-meta">
                <span>${visionProg.phase === 'saving' ? '저장 중…' : visionProg.phase === 'connecting' ? '연결 중…' : `${fmtBytes(visionProg.loaded)} / ${fmtBytes(visionProg.total)}`}</span>
                <span>${pct}%</span>
              </div>
            </div>`
          : '';
      visionBody.innerHTML = `
        <div class="pr-catalog-item${visionBusy ? ' is-downloading' : ''}">
          <div class="pr-catalog-head">
            <div class="pr-catalog-badges">
              <span class="pr-pill is-accent">YOLO26n</span>
              <span class="pr-pill">ONNX · 로컬</span>
              ${visionMeta && !visionMeta.isOfficial ? `<span class="pr-pill">커스텀</span>` : ''}
            </div>
            ${installed ? `<span class="pr-pill is-installed">설치됨</span>` : ''}
          </div>
          <div class="pr-catalog-title">${esc(visionMeta?.name || VISION_YOLO_MODEL.name)}</div>
          <div class="pr-catalog-desc">${esc(VISION_YOLO_MODEL.description)}</div>
          ${progHtml}
          ${visionErr ? `<div class="pr-error" style="margin-top:8px">${esc(visionErr)}</div>` : ''}
          <div class="pr-catalog-foot">
            <span class="pr-catalog-meta" title="${esc(VISION_YOLO_MODEL.repo)}">${
              visionMeta
                ? `${fmtBytes(visionMeta.sizeBytes)} · ${fmtDate(visionMeta.uploadedAt)}`
                : VISION_YOLO_MODEL.sizeLabel
            }</span>
            <div class="pr-catalog-actions">
              <button type="button" class="pr-btn pr-btn-sm ${installed ? '' : 'pr-btn-primary'}" id="pr-vision-dl-btn" ${visionBusy ? 'disabled' : ''}>
                ${SVG_DOWNLOAD}
                <span>${visionBusy ? '받는 중…' : installed ? '재설치' : '받기'}</span>
              </button>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-vision-upload-btn" ${visionBusy ? 'disabled' : ''} title="직접 .onnx 모델 파일 올리기 (커스텀 파인튜닝 모델 지원)">
                ${SVG_UPLOAD}
                <span>.onnx</span>
              </button>
              ${
                installed
                  ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-vision-del-btn" ${visionBusy ? 'disabled' : ''}>삭제</button>`
                  : ''
              }
              <a class="pr-icon-link" href="${esc(VISION_YOLO_MODEL.releaseUrl)}" target="_blank" rel="noopener noreferrer" title="GitHub 저장소 열기" aria-label="GitHub 저장소 열기">
                ${SVG_EXTERNAL}
              </a>
              <input type="file" id="pr-vision-onnx-input" accept=".onnx" hidden />
            </div>
          </div>
        </div>
      `;

      document.getElementById('pr-vision-dl-btn')?.addEventListener('click', () => {
        if (visionBusy) return;
        visionBusy = true;
        visionErr = '';
        visionProg = { loaded: 0, total: VISION_YOLO_MODEL.sizeBytes, phase: 'connecting' };
        renderVisionSection();
        void downloadVisionModel((p) => {
          visionProg = p;
          renderVisionSection();
        })
          .then((meta) => {
            visionMeta = meta;
          })
          .catch((e) => {
            visionErr = e instanceof Error ? e.message : String(e);
          })
          .finally(() => {
            visionBusy = false;
            visionProg = null;
            renderVisionSection();
          });
      });

      const onnxIn = document.getElementById('pr-vision-onnx-input') as HTMLInputElement | null;
      document.getElementById('pr-vision-upload-btn')?.addEventListener('click', () => onnxIn?.click());
      onnxIn?.addEventListener('change', () => {
        const f = onnxIn.files?.[0];
        onnxIn.value = '';
        if (!f || visionBusy) return;
        visionBusy = true;
        visionErr = '';
        renderVisionSection();
        void importVisionModelFile(f)
          .then((meta) => {
            visionMeta = meta;
          })
          .catch((e) => {
            visionErr = e instanceof Error ? e.message : String(e);
          })
          .finally(() => {
            visionBusy = false;
            renderVisionSection();
          });
      });

      document.getElementById('pr-vision-del-btn')?.addEventListener('click', () => {
        if (visionBusy) return;
        visionBusy = true;
        visionErr = '';
        renderVisionSection();
        void deleteVisionModel()
          .then(() => {
            visionMeta = null;
          })
          .catch((e) => {
            visionErr = e instanceof Error ? e.message : String(e);
          })
          .finally(() => {
            visionBusy = false;
            renderVisionSection();
          });
      });
    };

    void getVisionModelMeta().then((meta) => {
      visionMeta = meta;
      renderVisionSection();
    });
  }

  document.getElementById('pr-back-to-review')?.addEventListener('click', props.onBackToReview);

  const drop = document.getElementById('pr-model-drop');
  drop?.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('is-dragover');
  });
  drop?.addEventListener('dragleave', () => drop.classList.remove('is-dragover'));
  drop?.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) props.onImportFiles(() => importAnyModelFiles(files));
  });

  const prismZipIn = document.getElementById('pr-input-prism-zip') as HTMLInputElement | null;
  const prismDirIn = document.getElementById('pr-input-prism-dir') as HTMLInputElement | null;
  const miaiIn = document.getElementById('pr-input-miai') as HTMLInputElement | null;
  const pxrIn = document.getElementById('pr-input-pxr') as HTMLInputElement | null;

  document.getElementById('pr-pick-prism-zip')?.addEventListener('click', () => prismZipIn?.click());
  document.getElementById('pr-pick-prism-dir')?.addEventListener('click', () => prismDirIn?.click());
  document.getElementById('pr-pick-miai-file')?.addEventListener('click', () => miaiIn?.click());
  document.getElementById('pr-pick-pxr-file')?.addEventListener('click', () => pxrIn?.click());

  pxrIn?.addEventListener('change', () => {
    const files = Array.from(pxrIn.files || []);
    pxrIn.value = '';
    if (files.length) {
      props.onImportFiles(async () => {
        const out: StoredModelMeta[] = [];
        for (const f of files) out.push(await importPxrModelFile(f));
        return out;
      });
    }
  });
  prismZipIn?.addEventListener('change', () => {
    const files = Array.from(prismZipIn.files || []);
    prismZipIn.value = '';
    if (files.length) props.onImportFiles(() => importAnyModelFiles(files));
  });
  prismDirIn?.addEventListener('change', () => {
    const files = Array.from(prismDirIn.files || []);
    prismDirIn.value = '';
    if (files.length) props.onImportFiles(async () => [await importPrismModelFiles(files)]);
  });
  miaiIn?.addEventListener('change', () => {
    const files = Array.from(miaiIn.files || []);
    miaiIn.value = '';
    if (files.length) {
      props.onImportFiles(async () => {
        const out: StoredModelMeta[] = [];
        for (const f of files) out.push(await importMiaiModelFile(f));
        return out;
      });
    }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-dl-catalog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = OFFICIAL_MODEL_CATALOG.find((c) => c.id === btn.dataset.dlCatalog);
      if (entry) props.onDownloadCatalog(entry);
    });
  });

  document.getElementById('pr-dl-all-models')?.addEventListener('click', () => {
    props.onDownloadAllCatalog(OFFICIAL_MODEL_CATALOG);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-del-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delModel;
      if (id) props.onDeleteModel(id);
    });
  });
}
