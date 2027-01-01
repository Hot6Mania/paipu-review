/**
 * Local Model Vault, Official Model Catalog, Smart ZIP/Folder Upload,
 * Custom ONNX (`paipu-onnx-v1`) Upload, and GitHub Release URL Explorer (`/models`).
 */

import type { StoredModelMeta } from '../engines/types.ts';
import { getCustomModelColorHex, getCustomModelColorSlot } from '../storage/aiColors.ts';
import {
  discoverGitHubReleaseModels,
  downloadAndImportGitHubAsset,
  type DiscoveredGitHubAsset,
} from '../storage/githubModelImport.ts';
import {
  OFFICIAL_MODEL_CATALOG,
  PRISM_V4_CATALOG_ENTRIES,
  hasAnyPrismV4Installed,
  hasLegacyPrismV3Installed,
  isCatalogModelInstalled,
  type CatalogModelEntry,
} from '../storage/modelCatalog.ts';
import { importAnyModelFiles } from '../storage/modelVault.ts';
import {
  deleteVisionModel,
  downloadVisionModel,
  getVisionModelMeta,
  importVisionModelFile,
  VISION_YOLO_MODEL,
  type StoredVisionModelMeta,
  type VisionDownloadProgress,
} from '../storage/visionVault.ts';
import {
  esc,
  fmtBytes,
  fmtDate,
  formatPrismLabel,
  isPrismV3LegacyVersion,
  prismStyleBadgeText,
  SVG_DOWNLOAD,
  SVG_EXTERNAL,
  SVG_UPLOAD,
} from './uiUtils.ts';
import { getSavedLang, translateDomTree, translateText } from './i18n.ts';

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
  onClearModelError?: () => void;
  onImportFiles: (importer: () => Promise<StoredModelMeta[]>) => void;
  onDownloadCatalog: (entry: CatalogModelEntry) => void;
  onDownloadAllCatalog: (entries: readonly CatalogModelEntry[]) => void;
  onDeleteModel: (id: string) => void;
}

const GH_QUICK_REPOS = [
  { label: 'Miai · Mikiri', repo: 'nanomena/mikiri' },
  { label: 'Epsilon-Prism', repo: 'KoutaChan/Epsilon' },
  { label: 'PxR', repo: 'ShintaroMinami/pxr-mahjong' },
] as const;

let ghLastQuery = '';
let ghLastAssets: DiscoveredGitHubAsset[] = [];
let ghLastError = '';
let ghBusy = false;
let ghDownloadingUrl = '';
let ghDownloadPct = 0;

export function resetTransientModelViewState(): void {
  ghLastError = '';
}

function engineBadgeHtml(m: Pick<StoredModelMeta, 'engine' | 'version'>): string {
  if (m.engine === 'prism') return `<span class="pr-pill is-prism">Prism</span>`;
  if (m.engine === 'pxr') return `<span class="pr-pill is-pxr">PxR</span>`;
  if (m.engine === 'custom') {
    const slot = getCustomModelColorSlot(m.version);
    const hex = getCustomModelColorHex(m.version);
    return `<span class="pr-pill is-custom is-custom-${slot}" title="복기 색상 ${esc(hex)}">커스텀 ONNX</span>`;
  }
  return `<span class="pr-pill is-miai">Miai</span>`;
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
          .map((m) => {
            const colorDot =
              m.engine === 'custom'
                ? `<span class="pr-model-color-dot" style="background:${esc(getCustomModelColorHex(m.version))}" title="복기 추천 색상"></span>`
                : '';
            const authorTxt = m.author ? ` · ${esc(m.author)}` : '';
            const isLegacyPrism = m.engine === 'prism' && isPrismV3LegacyVersion(m.version, m.mode);
            const prismStylePill = m.engine === 'prism' ? prismStyleBadgeText(m.version, m.mode) : '';
            const displayTitle =
              m.engine === 'prism' ? formatPrismLabel(m.version, 'full', m.mode) : m.label;
            return `
          <div class="pr-model-item${isLegacyPrism ? ' is-legacy' : ''}">
            <div class="pr-model-item-top">
              <div>
                <div class="pr-model-badges-row">
                  ${engineBadgeHtml(m)}
                  <span class="pr-pill is-${m.mode}">${m.mode.toUpperCase()}</span>
                  ${m.bots ? `<span class="pr-pill">${esc(m.bots.join('·'))}</span>` : ''}
                  ${prismStylePill ? `<span class="pr-pill${isLegacyPrism ? ' is-legacy' : ''}">${esc(prismStylePill)}</span>` : ''}
                </div>
                <div class="pr-model-title">${colorDot}${esc(displayTitle)}</div>
              </div>
              <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-del-model="${esc(m.id)}">삭제</button>
            </div>
            <div class="pr-model-sub" title="${esc(`${m.fileName} · sha256:${m.sha256}`)}">
              ${fmtBytes(m.sizeBytes)} · ${fmtDate(m.uploadedAt)}${authorTxt}
            </div>
          </div>
        `;
          })
          .join('')}
      </div>`
    : `<div class="pr-empty">등록된 로컬 모델이 없습니다.<br/>위 영역에서 공식 모델을 내려받거나 직접 올려주세요.</div>`;

  const catalogHtml = OFFICIAL_MODEL_CATALOG.map((entry) => {
    const installed = isCatalogModelInstalled(entry, models);
    const isDownloading = downloadingId === entry.id;
    const isLegacy = Boolean(entry.legacy);
    return `
      <div class="pr-catalog-item${isDownloading ? ' is-downloading' : ''}${isLegacy ? ' is-legacy' : ''}">
        <div class="pr-catalog-head">
          <div class="pr-catalog-badges">
            <span class="pr-pill is-${entry.engine}">${entry.engine === 'prism' ? 'Prism' : entry.engine === 'pxr' ? 'PxR' : 'Miai'}</span>
            <span class="pr-pill is-${entry.mode}">${entry.mode.toUpperCase()}</span>
            ${entry.bots ? `<span class="pr-pill">${esc(entry.bots.join('·'))}</span>` : ''}
            ${entry.styleTag ? `<span class="pr-pill">${esc(entry.styleTag)}</span>` : ''}
            ${isLegacy ? `<span class="pr-pill is-legacy">구버전</span>` : ''}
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
              class="pr-btn pr-btn-sm ${installed || isLegacy ? '' : 'pr-btn-primary'}"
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

  const recommendedCatalog = OFFICIAL_MODEL_CATALOG.filter((entry) => !entry.legacy);
  const missingCatalog = recommendedCatalog.filter((entry) => !isCatalogModelInstalled(entry, models));
  const missingTotalBytes = missingCatalog.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  const showPrismV4Guide = hasLegacyPrismV3Installed(models) && !hasAnyPrismV4Installed(models);
  const prismV4GuideHtml = showPrismV4Guide
    ? `<div class="pr-v4-guide-strip">
        <div class="pr-v4-guide-text">
          <strong>Prism 4.0으로 갈아타 보세요</strong>
          <span>현재 설치된 Prism 3.0은 이전 버전이에요. 스타일별 4.0 모델로 더 정확하게 복기할 수 있어요.</span>
        </div>
        <div class="pr-v4-guide-acts">
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-dl-prism-v4-pack" ${modelBusy ? 'disabled' : ''}>
            ${SVG_DOWNLOAD}
            <span>4.0 3종 받기</span>
          </button>
        </div>
      </div>`
    : '';

  const errorBannerHtml = modelError
    ? `<div class="pr-error pr-error-dismissible" role="alert">
        <span>${esc(modelError)}</span>
        <button type="button" class="pr-error-close" id="pr-clear-model-err" aria-label="오류 메시지 닫기">×</button>
      </div>`
    : '';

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
      ${prismV4GuideHtml}
      <div class="pr-catalog-grid is-compact">${catalogHtml}</div>
      ${errorBannerHtml}
    </section>

    <details class="pr-fold pr-model-upload-fold"${modelError || ghLastAssets.length > 0 ? ' open' : ''}>
      <summary>직접 모델 올리기 · GitHub 주소로 찾기 · 자작 AI 등록</summary>
      <div class="pr-model-upload-body">
        <div class="pr-dropzone" id="pr-model-drop" tabindex="0" role="button">
          <div class="pr-dropzone-icon">${SVG_UPLOAD}</div>
          <div class="pr-dropzone-title">
            ${modelBusy && !downloadingId ? '모델을 확인하고 저장하고 있어요…' : '모델 파일이나 ZIP, 폴더를 여기에 끌어다 놓아 주세요'}
          </div>
          <div class="pr-dropzone-sub">
            ZIP이나 폴더를 통째로 올려도 필요한 파일만 알아서 찾아 등록해요.<br />
            <strong>Miai</strong> · <strong>Epsilon-Prism</strong> · <strong>PxR</strong> · <strong>직접 만든 ONNX AI</strong>를 지원해요.
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-any-files" ${modelBusy ? 'disabled' : ''}>
            ${SVG_UPLOAD}
            <span>파일 · ZIP 선택</span>
          </button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-pick-any-dir" ${modelBusy ? 'disabled' : ''}>
            폴더 통째로 선택
          </button>
          <input
            type="file"
            id="pr-input-any-files"
            accept=".zip,.safetensors,.mikiri,.pt,.pth,.onnx,.json,.bin"
            multiple
            hidden
          />
          <input type="file" id="pr-input-any-dir" webkitdirectory multiple hidden />
        </div>

        <div class="pr-gh-import-box">
          <div class="pr-gh-import-head">
            <strong>GitHub 주소로 모델 찾기</strong>
            <span class="pr-muted" style="font-size:0.8rem">저장소나 릴리스 주소를 넣으면 받을 수 있는 모델을 찾아줘요</span>
          </div>
          <div class="pr-gh-import-form">
            <input
              type="text"
              id="pr-gh-repo-input"
              class="pr-input pr-input-sm"
              value="${esc(ghLastQuery)}"
              placeholder="예: nanomena/mikiri 또는 GitHub 릴리스 주소 붙여넣기"
            />
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-gh-repo-scan" ${ghBusy || modelBusy ? 'disabled' : ''}>
              ${ghBusy ? '찾는 중…' : '모델 찾기'}
            </button>
          </div>
          <div class="pr-gh-quick-chips">
            ${GH_QUICK_REPOS.map(
              (r) =>
                `<button type="button" class="pr-chip-btn" data-gh-quick="${esc(r.repo)}" ${ghBusy || modelBusy ? 'disabled' : ''}>${esc(r.label)}</button>`,
            ).join('')}
          </div>
          <div id="pr-gh-results-slot"></div>
        </div>

        <div class="pr-guide-box" style="margin-top:10px;padding:12px 14px;font-size:0.84rem;line-height:1.6">
          <strong>올릴 수 있는 모델 안내</strong>
          <ul style="margin:6px 0 6px 18px;padding:0">
            <li><strong>Miai · Mikiri</strong>: <code>.safetensors</code> 또는 <code>.mikiri</code> 파일. 구버전과 새 버전 모두 바로 쓸 수 있어요.</li>
            <li><strong>Epsilon-Prism</strong>: <code>model.json</code>과 <code>weights.bin</code>이 들어있는 ZIP이나 폴더를 그대로 올려 주세요.</li>
            <li><strong>PxR</strong>: <code>pxr-mahjong</code> <code>.pt</code> 파일이나 그 파일이 들어있는 ZIP을 올려 주세요.</li>
            <li><strong>직접 만든 AI</strong>: <code>paipu-onnx-v1</code> 규격의 <code>.onnx</code> 파일이나 ZIP을 올리면, 내 기기 안에서만 안전하게 실행되고 복기 색상도 자동으로 맞춰드려요.</li>
          </ul>
          <span class="pr-muted">
            올린 모델은 내 기기에만 저장되며 외부로 전송되지 않아요. 다른 구조로 만든 모델은 <code>paipu-onnx-v1</code> 형식으로 변환해 올려 주세요.
          </span>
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

  // Render GitHub release explorer results slot
  const ghSlot = document.getElementById('pr-gh-results-slot');
  const renderGhSlot = () => {
    if (!ghSlot || !ghSlot.isConnected) return;
    if (ghLastError) {
      ghSlot.innerHTML = `<div class="pr-error pr-error-dismissible" style="margin-top:8px">
        <span>${esc(ghLastError)}</span>
        <button type="button" class="pr-error-close" id="pr-clear-gh-err" aria-label="닫기">×</button>
      </div>`;
      document.getElementById('pr-clear-gh-err')?.addEventListener('click', () => {
        ghLastError = '';
        renderGhSlot();
      });
      return;
    }
    if (!ghLastAssets.length) {
      ghSlot.innerHTML = '';
      return;
    }
    const hintLabel = (h: DiscoveredGitHubAsset['engineHint']) =>
      h === 'miai' ? 'Miai' : h === 'prism' ? 'Prism' : h === 'pxr' ? 'PxR' : h === 'custom' ? 'ONNX' : 'ZIP';
    const hintCls = (h: DiscoveredGitHubAsset['engineHint']) =>
      h === 'miai' ? 'is-miai' : h === 'prism' ? 'is-prism' : h === 'pxr' ? 'is-pxr' : h === 'custom' ? 'is-custom' : '';

    ghSlot.innerHTML = `
      <div class="pr-gh-asset-list">
        ${ghLastAssets
          .slice(0, 12)
          .map((a, idx) => {
            const isDl = ghDownloadingUrl === a.downloadUrl;
            return `
            <div class="pr-gh-asset-row">
              <div class="pr-gh-asset-info">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                  <span class="pr-pill ${hintCls(a.engineHint)}">${hintLabel(a.engineHint)}</span>
                  <span class="pr-pill">${esc(a.tag)}</span>
                  <strong class="pr-gh-asset-name" title="${esc(a.name)}">${esc(a.name)}</strong>
                </div>
                <span class="pr-muted" style="font-size:0.76rem">
                  ${a.sizeBytes > 0 ? fmtBytes(a.sizeBytes) : '직접 링크'} · ${esc(a.repo)}
                </span>
              </div>
              <div class="pr-gh-asset-acts">
                ${
                  a.canOneClickInstall
                    ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-gh-install="${idx}" ${modelBusy || Boolean(ghDownloadingUrl) ? 'disabled' : ''}>
                        ${SVG_DOWNLOAD}
                        <span>${isDl ? `${ghDownloadPct}%…` : '바로 등록'}</span>
                      </button>`
                    : `<a class="pr-btn pr-btn-sm" href="${esc(a.downloadUrl)}" target="_blank" rel="noopener noreferrer" title="파일을 내려받아 위 드롭존에 올려주세요">
                        ${SVG_EXTERNAL}
                        <span>파일 받기</span>
                      </a>`
                }
              </div>
            </div>
          `;
          })
          .join('')}
      </div>
    `;

    ghSlot.querySelectorAll<HTMLButtonElement>('[data-gh-install]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.ghInstall);
        const asset = ghLastAssets[idx];
        if (!asset || ghDownloadingUrl || modelBusy) return;
        ghDownloadingUrl = asset.downloadUrl;
        ghDownloadPct = 0;
        renderGhSlot();
        props.onImportFiles(async () => {
          try {
            return await downloadAndImportGitHubAsset(asset, (loaded, total) => {
              ghDownloadPct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
              renderGhSlot();
            });
          } finally {
            ghDownloadingUrl = '';
            ghDownloadPct = 0;
          }
        });
      });
    });
    translateDomTree(ghSlot, getSavedLang());
  };
  renderGhSlot();

  const runGhScan = async (overrideQuery?: string) => {
    const inp = document.getElementById('pr-gh-repo-input') as HTMLInputElement | null;
    const query = (overrideQuery ?? inp?.value ?? '').trim();
    if (!query || ghBusy) return;
    ghLastQuery = query;
    if (inp && overrideQuery) inp.value = overrideQuery;
    ghBusy = true;
    ghLastError = '';
    ghLastAssets = [];
    const scanBtn = document.getElementById('pr-gh-repo-scan') as HTMLButtonElement | null;
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.textContent = translateText('탐색 중…', getSavedLang());
    }
    try {
      const res = await discoverGitHubReleaseModels(query);
      ghLastAssets = res.assets;
      if (res.assets.length === 0) {
        ghLastError = translateText(
          `${res.target.fullRepo} 릴리스에서 호환 가능한 모델 파일(.safetensors, .zip, .pt, .onnx)을 찾지 못했습니다.`,
          getSavedLang(),
        );
      }
    } catch (err) {
      ghLastError = err instanceof Error ? err.message : String(err);
    } finally {
      ghBusy = false;
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.textContent = translateText('모델 찾기', getSavedLang());
      }
      renderGhSlot();
    }
  };

  document.getElementById('pr-gh-repo-scan')?.addEventListener('click', () => void runGhScan());
  document.getElementById('pr-gh-repo-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void runGhScan();
    }
  });
  document.querySelectorAll<HTMLButtonElement>('[data-gh-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const repo = btn.dataset.ghQuick;
      if (repo) void runGhScan(repo);
    });
  });

  document.getElementById('pr-clear-model-err')?.addEventListener('click', () => {
    props.onClearModelError?.();
  });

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
      const curLang = getSavedLang();
      const installed = Boolean(visionMeta);
      visionPill.textContent = translateText(installed ? '설치됨' : '미설치', curLang);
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
      translateDomTree(visionBody, curLang);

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

  const anyFilesIn = document.getElementById('pr-input-any-files') as HTMLInputElement | null;
  const anyDirIn = document.getElementById('pr-input-any-dir') as HTMLInputElement | null;

  document.getElementById('pr-pick-any-files')?.addEventListener('click', () => anyFilesIn?.click());
  document.getElementById('pr-pick-any-dir')?.addEventListener('click', () => anyDirIn?.click());

  anyFilesIn?.addEventListener('change', () => {
    const files = Array.from(anyFilesIn.files || []);
    anyFilesIn.value = '';
    if (files.length) props.onImportFiles(() => importAnyModelFiles(files));
  });
  anyDirIn?.addEventListener('change', () => {
    const files = Array.from(anyDirIn.files || []);
    anyDirIn.value = '';
    if (files.length) props.onImportFiles(() => importAnyModelFiles(files));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-dl-catalog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const entry = OFFICIAL_MODEL_CATALOG.find((c) => c.id === btn.dataset.dlCatalog);
      if (entry) props.onDownloadCatalog(entry);
    });
  });

  document.getElementById('pr-dl-all-models')?.addEventListener('click', () => {
    props.onDownloadAllCatalog(recommendedCatalog);
  });

  document.getElementById('pr-dl-prism-v4-pack')?.addEventListener('click', () => {
    props.onDownloadAllCatalog(PRISM_V4_CATALOG_ENTRIES);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-del-model]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delModel;
      if (id) props.onDeleteModel(id);
    });
  });
}
