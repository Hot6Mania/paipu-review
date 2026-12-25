/**
 * Main application controller for paipu-review:
 *  - New Review (paipu-select JSONL / Tenhou JSON upload, seat & local model selector, live worker progress)
 *  - Local Model Vault (OPFS / IndexedDB storage for Epsilon-Prism & Miai local models)
 *  - Local Review Library (IndexedDB saved reviews, re-open, export/import JSON, delete)
 *  - Integrated holo-tracker Review Viewer (with Quiz Mode & Local What-If)
 */

import {
  collectKnownSeatNames,
  extractBlundersFromRecords,
  filterBlunders,
  formatRoundLabel,
  type BlunderEntry,
} from '../engines/blunders.ts';
import { runMiaiReview } from '../engines/miaiRunner.ts';
import { runPrismReview } from '../engines/prismRunner.ts';
import { summarizeReviewSeats } from '../engines/summary.ts';
import type { ReviewProgress, ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import {
  checkConvertApiHealth,
  convertPaipuUrlViaApi,
  getSavedConvertApiUrl,
  isLikelyPaipuUrlOrId,
  setSavedConvertApiUrl,
} from '../parsers/convertClient.ts';
import { parseMjaiJsonlText, type ParsedPaipu } from '../parsers/mjai.ts';
import {
  OFFICIAL_MODEL_CATALOG,
  downloadCatalogModelToVault,
  isCatalogModelInstalled,
  type CatalogModelEntry,
} from '../storage/modelCatalog.ts';
import {
  deleteStoredModel,
  getStorageBackendInfo,
  importAnyModelFiles,
  importMiaiModelFile,
  importPrismModelFiles,
  listStoredModels,
  loadModelBytes,
} from '../storage/modelVault.ts';
import {
  deleteLibraryReview,
  exportReviewJsonFile,
  loadAllLibraryRecords,
  loadLibraryReview,
  saveReviewToLibrary,
  type ReviewLibraryItem,
  type StoredReviewRecord,
} from '../storage/reviewLibrary.ts';
import {
  addUserNickname,
  getQuizStats,
  getUserNicknames,
  matchesUserNickname,
  recordQuizResult,
  removeUserNickname,
  resetQuizStats,
  type QuizStats,
} from '../storage/userProfile.ts';
import { detachActiveViewer, mountLocalReviewViewer } from './viewerBridge.ts';

type AppView = 'review' | 'library' | 'blunders' | 'quiz' | 'models' | 'viewer';

function tileSvgPath(tc: string): string {
  const norm = tc === '5mr' ? '0m' : tc === '5pr' ? '0p' : tc === '5sr' ? '0s' : tc;
  return `/portal/tiles/${encodeURIComponent(norm)}.svg`;
}

function renderActionChip(action: string): string {
  const raw = String(action || '').trim();
  if (!raw) return '<span>-</span>';
  const low = raw.toLowerCase();
  const simpleMap: Record<string, string> = {
    skip: '스킵',
    pass: '스킵',
    none: '스킵',
    riichi: '리치',
    reach: '리치',
    tsumo: '쯔모',
    ron: '론',
    kita: '빼기북',
    nukidora: '빼기북',
    kyushu: '구종구패',
  };
  if (simpleMap[low]) return `<strong>${simpleMap[low]}</strong>`;
  if (raw.includes(':')) {
    const [prefix, rest] = raw.split(':', 2);
    const pl = prefix.toLowerCase();
    const labelMap: Record<string, string> = {
      riichi: '리치',
      reach: '리치',
      chi: '치',
      pon: '퐁',
      kan: '깡',
      ankan: '안깡',
      kakan: '가깡',
      daiminkan: '대명깡',
    };
    const tiles = rest.match(/5[mps]r|[1-9][mps]|[ESWNPFC]/g) || [];
    const imgs = tiles
      .map((t) => `<img class="pr-mini-tile" src="${tileSvgPath(t)}" alt="${esc(t)}" />`)
      .join('');
    return `<strong>${labelMap[pl] || esc(prefix)}</strong>${imgs}`;
  }
  if (/^(5[mps]r|[1-9][mps]|[ESWNPFC])$/.test(raw)) {
    return `<img class="pr-mini-tile" src="${tileSvgPath(raw)}" alt="${esc(raw)}" />`;
  }
  return `<strong>${esc(raw)}</strong>`;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleString('ko-KR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function miaiModelVersionFor(mode: '4p' | '3p', bot: string): string {
  const b = bot.toLowerCase();
  return mode === '3p' ? `miai-3p-${b}` : `miai-${b}`;
}

const NAV_LABELS: Record<string, { review: string; library: string; blunders: string; quiz: string; models: string }> = {
  ko: { review: '새 복기', library: '복기 기록', blunders: '악수 모음', quiz: '퀴즈', models: '로컬 모델' },
  ja: { review: '新規解析', library: '解析履歴', blunders: '悪手集', quiz: 'クイズ', models: 'ローカルモデル' },
  en: { review: 'Review', library: 'History', blunders: 'Blunders', quiz: 'Quiz', models: 'Models' },
  'zh-tw': { review: '新復盤', library: '復盤紀錄', blunders: '惡手集', quiz: '測驗', models: '本地模型' },
};

const SVG_UPLOAD = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
const SVG_FILE = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;
const SVG_DOWNLOAD = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
const SVG_EXTERNAL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`;
const SVG_CHECK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

interface ModelRunTarget {
  key: string;
  model: StoredModelMeta;
  bot?: string;
  modelVersion: string;
  title: string;
  subtitle: string;
}

const MIAI_BOT_LABELS: Record<string, string> = {
  B: 'Miai B · 균형',
  A: 'Miai A · 1등 지향',
  C: 'Miai C · 라스 회피',
  H: 'Miai H · 대인',
};

export class PaipuReviewApp {
  private readonly root: HTMLElement;
  private readonly toastEl: HTMLElement;
  private toastTimer: number | null = null;

  private view: AppView = 'review';
  private lang = 'ko';
  private models: StoredModelMeta[] = [];
  private library: ReviewLibraryItem[] = [];
  private allRecords: StoredReviewRecord[] = [];
  private allBlunders: BlunderEntry[] = [];
  private knownSeatNames: string[] = [];
  private userNicknames: string[] = getUserNicknames();
  private storageInfo = { backend: 'OPFS' as 'OPFS' | 'IndexedDB', usageBytes: 0, quotaBytes: 0 };

  // New Review state
  private parsedPaipu: ParsedPaipu | null = null;
  private paipuError = '';
  private paipuUrlInput = '';
  private convertApiUrl = getSavedConvertApiUrl();
  private convertApiPanelOpen = false;
  private convertApiCheckMsg = '';
  private convertApiCheckOk: boolean | null = null;
  private convertingUrl = false;
  private convertStatusText = '';
  private convertAbort: AbortController | null = null;
  private selectedTargetKeys = new Set<string>();
  private selectedMiaiBackend: 'auto' | 'webgpu' | 'wasm' = 'auto';
  private selectedSeatsMode: 'all' | number = 0;
  private focusSeat = 0;
  private running = false;
  private runStartedAt = 0;
  private progress: ReviewProgress | null = null;
  private batchTargets: ModelRunTarget[] = [];
  private batchIndex = 0;
  private batchDoneKeys = new Set<string>();
  private runError = '';

  // Model manager state
  private modelBusy = false;
  private modelError = '';
  private downloadingId = '';
  private downloadLoaded = 0;
  private downloadTotal = 0;

  // Library filter
  private libModeFilter: 'all' | '4p' | '3p' = 'all';

  // Blunders & Quiz state
  private blunderOnlyMine = true;
  private blunderModeFilter: 'all' | '4p' | '3p' = 'all';
  private blunderSevFilter: 'all' | 'major' | 'consensus' = 'all';
  private blunderSort: 'recent' | 'loss' = 'recent';
  private quizCatFilter: 'all' | 'discard' | 'riichi' | 'call' | 'dealin' = 'all';
  private quizModelFilter = 'all';
  private quizPaipuFilter = 'all';
  private quizPickerOpen = false;
  private quizDeck: BlunderEntry[] = [];
  private quizIdx = 0;
  private quizStats: QuizStats = getQuizStats();

  // Active viewer state (for instant language reload)
  private activeViewerArgs: {
    review: ReviewResultV1;
    focusSeat: number;
    roundIdx?: number;
    stepIdx?: number;
  } | null = null;

  constructor(root: HTMLElement, toastEl: HTMLElement) {
    this.root = root;
    this.toastEl = toastEl;
    try {
      const savedLang = localStorage.getItem('pr_lang');
      if (savedLang && ['ko', 'ja', 'en', 'zh-tw'].includes(savedLang)) this.lang = savedLang;
    } catch {
      // ignore
    }
  }

  async init(): Promise<void> {
    this.bindTopbar();
    await this.refreshData();
    this.render();
  }

  private showToast = (msg: string): void => {
    this.toastEl.textContent = msg;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
      this.toastTimer = null;
    }, 3200);
  };

  private bindTopbar(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.nav as AppView;
        if (target && !this.running) {
          this.switchView(target);
        }
      });
    });

    document.getElementById('pr-brand')?.addEventListener('click', (e) => {
      e.preventDefault();
      if (!this.running) this.switchView('review');
    });

    const syncLangButtons = () => {
      document.documentElement.lang = this.lang;
      document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
        const active = btn.dataset.lang === this.lang;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const lbl = NAV_LABELS[this.lang] || NAV_LABELS.ko;
      const navRev = document.getElementById('nav-btn-review');
      if (navRev) navRev.textContent = lbl.review;
      const navLib = document.getElementById('nav-btn-library');
      if (navLib) {
        navLib.innerHTML = `${esc(lbl.library)} <span class="pr-nav-pill" id="nav-lib-count">${this.library.length}</span>`;
      }
      const navBl = document.getElementById('nav-btn-blunders');
      if (navBl) {
        navBl.innerHTML = `${esc(lbl.blunders)} <span class="pr-nav-pill" id="nav-blunder-count">${this.filteredBlunders().length}</span>`;
      }
      const navQz = document.getElementById('nav-btn-quiz');
      if (navQz) navQz.textContent = lbl.quiz;
      const navMod = document.getElementById('nav-btn-models');
      if (navMod) {
        navMod.innerHTML = `${esc(lbl.models)} <span class="pr-nav-pill" id="nav-model-count">${this.models.length}</span>`;
      }
    };
    syncLangButtons();

    document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLang = btn.dataset.lang;
        if (!nextLang || nextLang === this.lang) return;
        this.lang = nextLang;
        try {
          localStorage.setItem('pr_lang', this.lang);
        } catch {
          // ignore
        }
        syncLangButtons();
        if (this.view === 'viewer' && this.activeViewerArgs) {
          const { review, focusSeat, roundIdx, stepIdx } = this.activeViewerArgs;
          void this.openReviewInViewer(review, focusSeat, { roundIdx, stepIdx });
        } else if (this.view === 'quiz') {
          void this.renderQuiz();
        }
      });
    });

    const themeBtn = document.getElementById('pr-theme-btn');
    const sunIcon = document.getElementById('pr-icon-sun');
    const moonIcon = document.getElementById('pr-icon-moon');
    const syncThemeIcon = () => {
      const cur = document.documentElement.dataset.theme || 'dark';
      sunIcon?.classList.toggle('hidden', cur !== 'dark');
      moonIcon?.classList.toggle('hidden', cur === 'dark');
    };
    syncThemeIcon();
    themeBtn?.addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme || 'dark';
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      document.body.dataset.theme = next;
      try {
        localStorage.setItem('pr_theme', next);
      } catch {
        // ignore
      }
      syncThemeIcon();
    });
  }

  private async refreshData(): Promise<void> {
    const [models, records, storageInfo] = await Promise.all([
      listStoredModels(),
      loadAllLibraryRecords(),
      getStorageBackendInfo(),
    ]);
    this.models = models;
    this.allRecords = records;
    this.library = records.map(({ payload: _omit, ...meta }) => meta);
    this.allBlunders = extractBlundersFromRecords(records);
    this.knownSeatNames = collectKnownSeatNames(records);
    this.userNicknames = getUserNicknames();
    this.storageInfo = storageInfo;
    this.updateNavBadges();
    this.autoSelectModel();
  }

  private filteredBlunders(): BlunderEntry[] {
    return filterBlunders(this.allBlunders, {
      nicknames: this.userNicknames,
      onlyMyNicknames: this.blunderOnlyMine,
      mode: this.blunderModeFilter,
      severity: this.blunderSevFilter,
      sort: this.blunderSort,
    });
  }

  private filteredQuizDeck(): BlunderEntry[] {
    let list = this.filteredBlunders();
    if (this.quizCatFilter !== 'all') {
      if (this.quizCatFilter === 'dealin') {
        list = list.filter((b) => b.ledToDealIn);
      } else {
        list = list.filter((b) => b.category === this.quizCatFilter);
      }
    }
    if (this.quizModelFilter !== 'all') {
      list = list.filter(
        (b) => b.modelVersion === this.quizModelFilter || b.consensusModels.includes(this.quizModelFilter),
      );
    }
    if (this.quizPaipuFilter !== 'all') {
      list = list.filter((b) => b.paipuId === this.quizPaipuFilter);
    }
    return list;
  }

  private autoSelectSeatForPaipu(paipu: ParsedPaipu): void {
    const nickIdx = paipu.seats.findIndex((s) => matchesUserNickname(s.nickname, this.userNicknames));
    let chosen = 0;
    if (nickIdx >= 0) {
      chosen = nickIdx;
    } else if (
      typeof paipu.preferred_seat === 'number' &&
      paipu.preferred_seat >= 0 &&
      paipu.preferred_seat < paipu.seats.length
    ) {
      chosen = paipu.preferred_seat;
    }
    this.selectedSeatsMode = chosen;
    this.focusSeat = chosen;
  }

  private existingReviewsForPaipu(paipuId: string): StoredReviewRecord[] {
    return this.allRecords.filter((r) => r.paipu_id === paipuId);
  }

  private hasExistingReviewForTarget(paipuId: string, modelVersion: string): StoredReviewRecord | undefined {
    const seatWanted = this.selectedSeatsMode;
    return this.allRecords.find((r) => {
      if (r.paipu_id !== paipuId || r.model_version !== modelVersion) return false;
      if (seatWanted === 'all') return true;
      // Check if that seat actually has decisions in the saved review
      const hasSeat = r.payload.rounds.some((rnd) => rnd.decisions.some((d) => d.seat === seatWanted));
      return hasSeat || r.focus_seat === seatWanted;
    });
  }

  private updateNavBadges(): void {
    const mc = document.getElementById('nav-model-count');
    const lc = document.getElementById('nav-lib-count');
    const bc = document.getElementById('nav-blunder-count');
    if (mc) mc.textContent = String(this.models.length);
    if (lc) lc.textContent = String(this.library.length);
    if (bc) bc.textContent = String(this.filteredBlunders().length);
    document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.nav === this.view);
    });
  }

  private availableRunTargets(): ModelRunTarget[] {
    const compat = this.compatibleModels();
    const targets: ModelRunTarget[] = [];
    const seen = new Set<string>();
    for (const m of compat) {
      if (m.engine === 'prism') {
        const key = `${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({
          key,
          model: m,
          modelVersion: m.version,
          title: m.label,
          subtitle: `Prism · ${m.mode.toUpperCase()} · ${fmtBytes(m.sizeBytes)}`,
        });
      } else {
        const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
        for (const b of bots) {
          const mv = miaiModelVersionFor(m.mode, b);
          const key = `${m.id}:${b}`;
          if (seen.has(key)) continue;
          seen.add(key);
          targets.push({
            key,
            model: m,
            bot: b,
            modelVersion: mv,
            title: MIAI_BOT_LABELS[b] || `Miai ${b}`,
            subtitle: `Miai · ${m.mode.toUpperCase()} · ${fmtBytes(m.sizeBytes)}`,
          });
        }
      }
    }
    return targets;
  }

  private autoSelectModel(): void {
    const targets = this.availableRunTargets();
    const validKeys = new Set(targets.map((t) => t.key));
    for (const k of Array.from(this.selectedTargetKeys)) {
      if (!validKeys.has(k)) this.selectedTargetKeys.delete(k);
    }
    if (this.selectedTargetKeys.size === 0 && targets.length > 0) {
      // Default to recommended comparison pair: Prism + Miai B (or first available)
      const prism = targets.find((t) => t.model.engine === 'prism');
      const miaiB = targets.find((t) => t.model.engine === 'miai' && t.bot === 'B');
      const miaiH = targets.find((t) => t.model.engine === 'miai' && t.bot === 'H');
      if (prism) this.selectedTargetKeys.add(prism.key);
      if (miaiB) this.selectedTargetKeys.add(miaiB.key);
      else if (miaiH) this.selectedTargetKeys.add(miaiH.key);
      if (this.selectedTargetKeys.size === 0) {
        this.selectedTargetKeys.add(targets[0].key);
      }
    }
  }

  private compatibleModels(): StoredModelMeta[] {
    if (!this.parsedPaipu) return this.models;
    return this.models.filter((m) => m.mode === this.parsedPaipu!.mode);
  }

  private switchView(v: AppView): void {
    if ((this.view === 'viewer' || this.view === 'quiz') && v !== this.view) {
      detachActiveViewer();
      document.title = 'paipu-review · 마작 패보 복기';
    }
    this.view = v;
    if (v === 'quiz') {
      this.quizDeck = this.filteredQuizDeck();
      this.quizIdx = 0;
    }
    this.updateNavBadges();
    this.render();
  }

  private render(): void {
    this.updateNavBadges();
    if (this.view === 'review') this.renderReviewLauncher();
    else if (this.view === 'models') this.renderModelManager();
    else if (this.view === 'library') this.renderLibrary();
    else if (this.view === 'blunders') this.renderBlunders();
    else if (this.view === 'quiz') void this.renderQuiz();
  }

  // =========================================================================
  // View 1: New Review Launcher
  // =========================================================================

  private renderReviewLauncher(): void {
    const targets = this.availableRunTargets();
    const selectedTargets = targets.filter((t) => this.selectedTargetKeys.has(t.key));
    const hasSelectedMiai = selectedTargets.some((t) => t.model.engine === 'miai');
    const webgpuAvail = typeof navigator !== 'undefined' && 'gpu' in navigator;

    const existingForPaipu = this.parsedPaipu ? this.existingReviewsForPaipu(this.parsedPaipu.paipu_id) : [];
    const existingBannerHtml =
      this.parsedPaipu && existingForPaipu.length > 0
        ? `
          <div class="pr-dup-banner">
            <div class="pr-dup-info">
              <span class="pr-pill is-done-pill">이미 복기됨</span>
              <span class="pr-dup-models">${existingForPaipu.map((r) => esc(r.model_version)).join(' · ')}</span>
            </div>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-open-existing-review">기존 복기 바로 열기</button>
          </div>
        `
        : '';

    const selectedSeatObj =
      this.parsedPaipu && typeof this.selectedSeatsMode === 'number'
        ? this.parsedPaipu.seats[this.selectedSeatsMode]
        : null;
    const selectedSeatIsReg = selectedSeatObj
      ? matchesUserNickname(selectedSeatObj.nickname, this.userNicknames)
      : true;

    const previewHtml = this.parsedPaipu
      ? `
        <div class="pr-paipu-preview">
          <div class="pr-paipu-meta">
            <span class="pr-pill is-${this.parsedPaipu.mode}">${this.parsedPaipu.mode === '3p' ? '3인마작' : '4인마작'}</span>
            <span class="pr-pill">${this.parsedPaipu.round_type === 2 ? '동풍전' : '반장전'}</span>
            <span class="pr-pill">총 ${this.parsedPaipu.rounds.length}국</span>
            <strong>${esc(this.parsedPaipu.source_name)}</strong>
            ${
              this.parsedPaipu.paipu_url
                ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-copy-preview-link" title="${esc(this.parsedPaipu.paipu_url)}">패보 링크 복사</button>`
                : ''
            }
          </div>
          ${existingBannerHtml}
          <div class="pr-seat-label-row">
            <span class="pr-seat-label">복기할 시점</span>
            ${
              selectedSeatObj && !selectedSeatIsReg
                ? `<button type="button" class="pr-nick-quick-btn" id="pr-quick-add-nick" data-nick="${esc(selectedSeatObj.nickname)}">+ ${esc(selectedSeatObj.nickname)} 내 닉네임 등록</button>`
                : ''
            }
          </div>
          <div class="pr-seat-grid">
            ${this.parsedPaipu.seats
              .map((s, i) => {
                const isMe = matchesUserNickname(s.nickname, this.userNicknames);
                const isUrlSeat = this.parsedPaipu?.preferred_seat === i;
                return `
              <button type="button" class="pr-seat-chip ${this.selectedSeatsMode === i ? 'is-active' : ''}" data-seat-pick="${i}">
                <span>${i + 1}. ${esc(s.nickname)}</span>
                ${isMe ? '<span class="pr-seat-me-tag">내 계정</span>' : isUrlSeat ? '<span class="pr-seat-me-tag">패보 시점</span>' : ''}
              </button>
            `;
              })
              .join('')}
            <button type="button" class="pr-seat-chip ${this.selectedSeatsMode === 'all' ? 'is-active' : ''}" data-seat-pick="all">
              전체
            </button>
          </div>
          <div class="pr-nick-inline">
            <span class="pr-nick-inline-lbl">등록 닉네임</span>
            ${
              this.userNicknames.length > 0
                ? this.userNicknames
                    .map(
                      (n) =>
                        `<span class="pr-nick-chip is-compact">${esc(n)}<button type="button" data-review-del-nick="${esc(n)}" aria-label="삭제">×</button></span>`,
                    )
                    .join('')
                : `<span class="pr-muted" style="font-size:0.82rem">닉네임을 등록하면 자동 선택됩니다</span>`
            }
            <div class="pr-nick-inline-add">
              <input type="text" id="pr-review-nick-input" class="pr-input pr-input-xs" placeholder="부계·타 플랫폼 닉네임 추가" />
              <button type="button" class="pr-btn pr-btn-sm" id="pr-review-nick-add">추가</button>
            </div>
          </div>
        </div>
      `
      : '';

    const modelPickerHtml = targets.length
      ? `
        <div class="pr-model-pick-grid">
          ${targets
            .map((t) => {
              const sel = this.selectedTargetKeys.has(t.key);
              const doneRec = this.parsedPaipu
                ? this.hasExistingReviewForTarget(this.parsedPaipu.paipu_id, t.modelVersion)
                : undefined;
              return `
                <button
                  type="button"
                  class="pr-model-pick-card ${sel ? 'is-selected' : ''} ${doneRec ? 'is-already-done' : ''}"
                  data-target-key="${esc(t.key)}"
                  aria-pressed="${sel ? 'true' : 'false'}"
                >
                  <span class="pr-model-check">${SVG_CHECK}</span>
                  <div class="pr-model-pick-info">
                    <div class="pr-model-pick-name">
                      <span>${esc(t.title)}</span>
                      ${doneRec ? '<span class="pr-done-badge">복기 완료</span>' : ''}
                    </div>
                    <div class="pr-model-pick-sub">${esc(t.subtitle)}</div>
                  </div>
                </button>
              `;
            })
            .join('')}
        </div>
      `
      : `<div class="pr-empty" style="padding:18px 12px">${
          this.parsedPaipu
            ? `${this.parsedPaipu.mode.toUpperCase()} 호환 모델이 없습니다`
            : '등록된 로컬 모델이 없습니다'
        }</div>`;

    const miaiExtraHtml = hasSelectedMiai
      ? `
        <div class="pr-field">
          <label for="pr-miai-backend">Miai 실행 백엔드</label>
          <select id="pr-miai-backend" class="pr-select">
            <option value="auto" ${this.selectedMiaiBackend === 'auto' ? 'selected' : ''}>자동 · ${webgpuAvail ? 'WebGPU 우선' : 'WASM'}</option>
            <option value="webgpu" ${this.selectedMiaiBackend === 'webgpu' ? 'selected' : ''} ${webgpuAvail ? '' : 'disabled'}>WebGPU${webgpuAvail ? '' : ' · 미지원'}</option>
            <option value="wasm" ${this.selectedMiaiBackend === 'wasm' ? 'selected' : ''}>WASM</option>
          </select>
        </div>
      `
      : '';

    const singlePct =
      this.progress && this.progress.total > 0
        ? Math.min(1, this.progress.completed / this.progress.total)
        : 0;
    const totalBatch = Math.max(1, this.batchTargets.length);
    const pct = Math.min(100, Math.round(((this.batchIndex + singlePct) / totalBatch) * 100));
    const elapsedSec = this.running
      ? ((performance.now() - this.runStartedAt) / 1000).toFixed(1)
      : '0.0';

    const batchChipsHtml =
      this.running && this.batchTargets.length > 1
        ? `
          <div class="pr-batch-chips">
            ${this.batchTargets
              .map((bt, idx) => {
                const isDone = this.batchDoneKeys.has(bt.key);
                const isCur = idx === this.batchIndex && !isDone;
                const cls = isDone ? 'is-done' : isCur ? 'is-running' : '';
                return `<span class="pr-batch-chip ${cls}">${isDone ? '✓ ' : ''}${esc(bt.title)}</span>`;
              })
              .join('')}
          </div>
        `
        : '';

    const progressHtml = this.running
      ? `
        <div class="pr-progress-box">
          <div style="font-weight:700;font-size:0.94rem">
            ${
              this.batchTargets.length > 1
                ? `모델 비교 복기 진행 중 · ${Math.min(this.batchIndex + 1, this.batchTargets.length)}/${this.batchTargets.length}`
                : '로컬 AI 복기 진행 중…'
            }
          </div>
          <div class="pr-progress-track"><div class="pr-progress-fill" style="width:${pct}%"></div></div>
          <div class="pr-progress-detail">
            <span>${esc(this.progress?.detail || '초기화 중…')}</span>
            <span>${pct}% · ${elapsedSec}초</span>
          </div>
          ${batchChipsHtml}
        </div>
      `
      : '';

    this.root.innerHTML = `
      <section class="pr-hero">
        <div>
          <h1>로컬 AI 패보 복기</h1>
          <p>
            브라우저에 올린 <strong>Epsilon-Prism</strong>, <strong>Miai</strong> 로컬 모델로 서버 없이 패보를 복기합니다.
          </p>
        </div>
        <div class="pr-hero-actions">
          <button type="button" class="pr-btn" id="pr-goto-models">
            로컬 모델 · ${this.models.length}
          </button>
        </div>
      </section>

      <div class="pr-grid">
        <section class="pr-card">
          <div class="pr-card-head">
            <h2><span class="pr-step-badge">1</span>패보 불러오기</h2>
          </div>

          <div class="pr-url-box">
            <div class="pr-url-head">
              <span class="pr-url-title">패보 URL · ID 변환</span>
              <button type="button" class="pr-api-toggle" id="pr-toggle-api-panel">
                <span class="pr-status-dot ${this.convertApiUrl ? 'is-ready' : ''}"></span>
                <span>${this.convertApiUrl ? 'API 연결됨' : '변환 API 설정'}</span>
              </button>
            </div>
            <div class="pr-input-row">
              <input
                type="text"
                id="pr-url-input"
                class="pr-input"
                value="${esc(this.paipuUrlInput)}"
                placeholder="작혼·마작일번가·홀로마작 URL 또는 패보 ID"
                ${this.convertingUrl ? 'disabled' : ''}
              />
              ${
                this.convertingUrl
                  ? `<button type="button" class="pr-btn pr-btn-danger" id="pr-cancel-convert-btn">취소</button>`
                  : `<button type="button" class="pr-btn pr-btn-primary" id="pr-convert-url-btn">불러오기</button>`
              }
            </div>
            ${
              this.convertingUrl && this.convertStatusText
                ? `<div class="pr-url-progress"><span>${esc(this.convertStatusText)}</span></div>`
                : ''
            }
            ${
              this.convertApiPanelOpen
                ? `
              <div class="pr-api-panel">
                <div class="pr-input-row">
                  <input
                    type="url"
                    id="pr-api-base-input"
                    class="pr-input"
                    value="${esc(this.convertApiUrl)}"
                    placeholder="https://converter.example.com"
                  />
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-save-api-btn">저장</button>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-check-api-btn">연결 확인</button>
                </div>
                ${
                  this.convertApiCheckMsg
                    ? `<div class="pr-api-status ${this.convertApiCheckOk ? 'is-ok' : 'is-err'}">${esc(this.convertApiCheckMsg)}</div>`
                    : ''
                }
                <div class="pr-api-note">
                  직접 배포한 <code>paipu-select</code> 호환 변환 서버 주소를 입력하면 <code>/api/convert</code>로 작혼·천봉 패보 URL을 바로 변환합니다.
                </div>
              </div>
            `
                : ''
            }
          </div>

          <div class="pr-divider">또는 파일 · 텍스트</div>

          <div class="pr-dropzone" id="pr-paipu-drop" tabindex="0" role="button">
            <div class="pr-dropzone-icon">${SVG_FILE}</div>
            <div class="pr-dropzone-title">JSONL 또는 JSON 패보 파일을 끌어다 놓거나 클릭하세요</div>
            <div class="pr-dropzone-sub">
              <code>PAIPU_Epsilon.jsonl</code> · <code>PAIPU_Epsilon_3P.jsonl</code> · 천봉 JSON · <code>.review.json</code>
            </div>
            <input type="file" id="pr-paipu-file" accept=".jsonl,.json,.ndjson,.txt" hidden />
          </div>

          <div class="pr-paste-wrap">
            <textarea
              id="pr-paipu-paste"
              class="pr-textarea"
              placeholder="MJAI JSONL 또는 천봉 JSON 텍스트 붙여넣기"
            ></textarea>
            <div style="margin-top:8px;display:flex;gap:8px;justify-content:flex-end">
              <button type="button" class="pr-btn pr-btn-sm" id="pr-parse-paste-btn">텍스트 불러오기</button>
            </div>
          </div>

          ${this.paipuError ? `<div class="pr-error">${esc(this.paipuError)}</div>` : ''}
          ${previewHtml}
        </section>

        <section class="pr-card">
          <div class="pr-card-head">
            <h2><span class="pr-step-badge">2</span>모델 선택 및 복기</h2>
          </div>

          <div class="pr-field">
            <div class="pr-model-pick-head">
              <label>로컬 모델 · 여러 개 선택하면 한 번에 비교 복기</label>
              ${
                targets.length > 1
                  ? `
                <div class="pr-model-pick-actions">
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-select-all-models">전체 선택</button>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-clear-models">해제</button>
                </div>
              `
                  : ''
              }
            </div>
            ${modelPickerHtml}
          </div>

          ${miaiExtraHtml}

          ${
            this.parsedPaipu && this.selectedSeatsMode === 'all'
              ? `
            <div class="pr-field">
              <label for="pr-focus-seat">기본 표시 시점</label>
              <select id="pr-focus-seat" class="pr-select">
                ${this.parsedPaipu.seats
                  .map(
                    (s, i) =>
                      `<option value="${i}" ${i === this.focusSeat ? 'selected' : ''}>${i + 1}번 자리 · ${esc(s.nickname)}</option>`,
                  )
                  .join('')}
              </select>
            </div>
          `
              : ''
          }

          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
            <button
              type="button"
              class="pr-btn pr-btn-primary"
              id="pr-run-review-btn"
              style="flex:1"
              ${!this.parsedPaipu || selectedTargets.length === 0 || this.running ? 'disabled' : ''}
            >
              ${
                this.running
                  ? '복기 실행 중…'
                  : selectedTargets.length > 1
                    ? `${selectedTargets.length}개 모델 동시 비교 복기 시작`
                    : '복기 시작'
              }
            </button>
            ${
              targets.length === 0
                ? `<button type="button" class="pr-btn" id="pr-quick-add-model">모델 관리 →</button>`
                : ''
            }
          </div>

          ${
            targets.length === 0
              ? (() => {
                  const targetMode = this.parsedPaipu?.mode;
                  const suggested = OFFICIAL_MODEL_CATALOG.filter(
                    (c) => !targetMode || c.mode === targetMode,
                  );
                  const dlPct =
                    this.downloadTotal > 0
                      ? Math.min(100, Math.round((this.downloadLoaded / this.downloadTotal) * 100))
                      : 0;
                  return `
                    <div class="pr-quick-dl-box">
                      <div class="pr-quick-dl-title">공식 모델 바로 받기</div>
                      <div class="pr-quick-dl-row">
                        ${suggested
                          .map(
                            (c) => `
                          <button type="button" class="pr-btn pr-btn-sm" data-dl-catalog="${esc(c.id)}" ${this.modelBusy ? 'disabled' : ''}>
                            ${SVG_DOWNLOAD}
                            <span>${this.downloadingId === c.id ? `${dlPct}%` : `${esc(c.name)} · ${esc(c.sizeLabel)}`}</span>
                          </button>
                        `,
                          )
                          .join('')}
                      </div>
                    </div>
                  `;
                })()
              : ''
          }

          ${this.modelError ? `<div class="pr-error">${esc(this.modelError)}</div>` : ''}
          ${this.runError ? `<div class="pr-error">${esc(this.runError)}</div>` : ''}
          ${progressHtml}

          <div class="pr-guide-box">
            <strong>사용 방법</strong><br />
            1. 작혼·천봉 패보 URL을 입력하거나 MJAI JSONL, 천봉 JSON 파일을 불러옵니다.<br />
            2. <strong>로컬 모델</strong> 탭에서 Epsilon-Prism 또는 Miai 모델을 내려받거나 직접 등록합니다.<br />
            3. 복기를 시작하면 퀴즈 모드와 국면 편집까지 브라우저 안에서 바로 동작합니다.
          </div>
        </section>
      </div>
    `;

    document.getElementById('pr-goto-models')?.addEventListener('click', () => this.switchView('models'));
    document.getElementById('pr-quick-add-model')?.addEventListener('click', () => this.switchView('models'));

    document.getElementById('pr-copy-preview-link')?.addEventListener('click', () => {
      const link = this.parsedPaipu?.paipu_url;
      if (!link) return;
      void navigator.clipboard.writeText(link).then(
        () => this.showToast(`패보 링크 복사됨: ${link}`),
        () => this.showToast('클립보드 복사에 실패했습니다.'),
      );
    });

    document.getElementById('pr-toggle-api-panel')?.addEventListener('click', () => {
      this.convertApiPanelOpen = !this.convertApiPanelOpen;
      this.render();
    });

    const urlInput = document.getElementById('pr-url-input') as HTMLInputElement | null;
    urlInput?.addEventListener('input', () => {
      this.paipuUrlInput = urlInput.value;
    });
    urlInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handleConvertPaipuUrl();
      }
    });

    document.getElementById('pr-convert-url-btn')?.addEventListener('click', () => {
      void this.handleConvertPaipuUrl();
    });

    document.getElementById('pr-cancel-convert-btn')?.addEventListener('click', () => {
      this.convertAbort?.abort();
    });

    const apiBaseInput = document.getElementById('pr-api-base-input') as HTMLInputElement | null;
    document.getElementById('pr-save-api-btn')?.addEventListener('click', () => {
      try {
        this.convertApiUrl = setSavedConvertApiUrl(apiBaseInput?.value || '');
        this.convertApiCheckOk = true;
        this.convertApiCheckMsg = this.convertApiUrl ? '변환 API 주소를 저장했습니다.' : '변환 API 주소를 초기화했습니다.';
      } catch (err) {
        this.convertApiCheckOk = false;
        this.convertApiCheckMsg = err instanceof Error ? err.message : String(err);
      }
      this.render();
    });

    document.getElementById('pr-check-api-btn')?.addEventListener('click', async () => {
      const raw = apiBaseInput?.value || this.convertApiUrl;
      if (!raw.trim()) {
        this.convertApiCheckOk = false;
        this.convertApiCheckMsg = '먼저 변환 API 주소를 입력해 주세요.';
        this.render();
        return;
      }
      try {
        this.convertApiUrl = setSavedConvertApiUrl(raw);
      } catch (err) {
        this.convertApiCheckOk = false;
        this.convertApiCheckMsg = err instanceof Error ? err.message : String(err);
        this.render();
        return;
      }
      this.convertApiCheckOk = null;
      this.convertApiCheckMsg = '연결 확인 중…';
      this.render();
      const health = await checkConvertApiHealth(this.convertApiUrl);
      this.convertApiCheckOk = health.ok;
      this.convertApiCheckMsg = health.ok
        ? `연결 정상${health.version ? ` · v${health.version}` : ''}`
        : health.error || '연결 실패';
      this.render();
    });

    const drop = document.getElementById('pr-paipu-drop');
    const fileInput = document.getElementById('pr-paipu-file') as HTMLInputElement | null;
    drop?.addEventListener('click', () => fileInput?.click());
    drop?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput?.click();
      }
    });
    drop?.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('is-dragover');
    });
    drop?.addEventListener('dragleave', () => drop.classList.remove('is-dragover'));
    drop?.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.handlePaipuFile(f);
    });
    fileInput?.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      if (f) void this.handlePaipuFile(f);
      fileInput.value = '';
    });

    document.getElementById('pr-parse-paste-btn')?.addEventListener('click', () => {
      const ta = document.getElementById('pr-paipu-paste') as HTMLTextAreaElement | null;
      if (ta) void this.handlePaipuText(ta.value, 'pasted_paipu.jsonl');
    });

    document.getElementById('pr-open-existing-review')?.addEventListener('click', () => {
      if (!this.parsedPaipu) return;
      const existing = this.existingReviewsForPaipu(this.parsedPaipu.paipu_id);
      if (!existing.length) return;
      const seatToOpen = typeof this.selectedSeatsMode === 'number' ? this.selectedSeatsMode : (existing[0].focus_seat ?? 0);
      void this.openReviewInViewer(existing[0].payload, seatToOpen);
    });

    document.getElementById('pr-quick-add-nick')?.addEventListener('click', (ev) => {
      const nick = (ev.currentTarget as HTMLButtonElement).dataset.nick || '';
      if (!nick) return;
      this.userNicknames = addUserNickname(nick);
      this.updateNavBadges();
      this.showToast(`내 닉네임에 "${nick}" 등록됨`);
      this.render();
    });

    const addReviewNick = () => {
      const inp = document.getElementById('pr-review-nick-input') as HTMLInputElement | null;
      const val = inp?.value.trim() || '';
      if (!val) return;
      this.userNicknames = addUserNickname(val);
      if (this.parsedPaipu) this.autoSelectSeatForPaipu(this.parsedPaipu);
      this.updateNavBadges();
      this.showToast(`닉네임 "${val}" 등록됨`);
      this.render();
    };
    document.getElementById('pr-review-nick-add')?.addEventListener('click', addReviewNick);
    document.getElementById('pr-review-nick-input')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        addReviewNick();
      }
    });
    document.querySelectorAll<HTMLButtonElement>('[data-review-del-nick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nick = btn.dataset.reviewDelNick || '';
        if (!nick) return;
        this.userNicknames = removeUserNickname(nick);
        this.updateNavBadges();
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-seat-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.seatPick;
        if (val === 'all') {
          this.selectedSeatsMode = 'all';
        } else {
          const idx = Number(val);
          this.selectedSeatsMode = idx;
          this.focusSeat = idx;
        }
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-target-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.targetKey;
        if (!key || this.running) return;
        if (this.selectedTargetKeys.has(key)) this.selectedTargetKeys.delete(key);
        else this.selectedTargetKeys.add(key);
        this.render();
      });
    });

    document.getElementById('pr-select-all-models')?.addEventListener('click', () => {
      if (this.running) return;
      for (const t of this.availableRunTargets()) this.selectedTargetKeys.add(t.key);
      this.render();
    });

    document.getElementById('pr-clear-models')?.addEventListener('click', () => {
      if (this.running) return;
      this.selectedTargetKeys.clear();
      this.render();
    });

    const backSel = document.getElementById('pr-miai-backend') as HTMLSelectElement | null;
    backSel?.addEventListener('change', () => {
      this.selectedMiaiBackend = backSel.value as 'auto' | 'webgpu' | 'wasm';
    });

    const focusSel = document.getElementById('pr-focus-seat') as HTMLSelectElement | null;
    focusSel?.addEventListener('change', () => {
      this.focusSeat = Number(focusSel.value);
    });

    document.getElementById('pr-run-review-btn')?.addEventListener('click', () => {
      void this.startLocalReview();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-dl-catalog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = OFFICIAL_MODEL_CATALOG.find((c) => c.id === btn.dataset.dlCatalog);
        if (entry) void this.handleCatalogDownload(entry);
      });
    });
  }

  private async handleConvertPaipuUrl(): Promise<void> {
    if (this.convertingUrl) return;
    this.paipuError = '';
    if (!this.convertApiUrl) {
      this.convertApiPanelOpen = true;
      this.paipuError = '먼저 변환 API 주소를 입력해 저장해 주세요.';
      this.render();
      return;
    }

    const ctrl = new AbortController();
    this.convertAbort = ctrl;
    this.convertingUrl = true;
    this.convertStatusText = '변환 서버에 요청 중…';
    this.render();

    try {
      const parsed = await convertPaipuUrlViaApi({
        paipuUrl: this.paipuUrlInput,
        apiBase: this.convertApiUrl,
        signal: ctrl.signal,
        onStatus: (st) => {
          this.convertStatusText = st.message;
          this.render();
        },
      });
      this.parsedPaipu = parsed;
      this.autoSelectSeatForPaipu(parsed);
      this.autoSelectModel();
      const existing = this.existingReviewsForPaipu(parsed.paipu_id);
      if (existing.length > 0) {
        this.showToast(`이미 복기한 패보입니다 · ${existing.map((r) => r.model_version).join(', ')}`);
      } else {
        this.showToast(`${parsed.mode.toUpperCase()} 패보 변환 완료 · ${parsed.rounds.length}국`);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.paipuError = err instanceof Error ? err.message : String(err);
      } else {
        this.showToast('패보 변환을 취소했습니다.');
      }
    } finally {
      this.convertingUrl = false;
      this.convertStatusText = '';
      this.convertAbort = null;
      this.render();
    }
  }

  private async handlePaipuFile(file: File): Promise<void> {
    const text = await file.text();
    await this.handlePaipuText(text, file.name);
  }

  private async handlePaipuText(text: string, sourceName: string): Promise<void> {
    this.paipuError = '';
    const trimmed = text.trim();
    if (!trimmed) {
      this.paipuError = '패보 내용이 비어 있습니다.';
      this.render();
      return;
    }

    // If user pasted a Majsoul/Tenhou URL or bare paipu ID into the text box, route directly to URL converter
    if (!trimmed.startsWith('{') && !trimmed.includes('\n') && isLikelyPaipuUrlOrId(trimmed)) {
      this.paipuUrlInput = trimmed;
      await this.handleConvertPaipuUrl();
      return;
    }

    // Check if user dropped an already-completed `.review.json` (ReviewResultV1)
    if (trimmed.startsWith('{') && !trimmed.includes('\n{')) {
      try {
        const parsed = JSON.parse(trimmed) as Partial<ReviewResultV1>;
        if (parsed.schema_version === 1 && Array.isArray(parsed.rounds) && parsed.model_version) {
          const rev = parsed as ReviewResultV1;
          rev.engine = rev.engine || (rev.model_version.includes('miai') ? 'miai' : 'prism');
          rev.seat_summaries = rev.seat_summaries ?? summarizeReviewSeats(rev);
          const rec = await saveReviewToLibrary(rev, { sourceName });
          await this.refreshData();
          this.showToast('저장된 복기 결과를 불러왔습니다.');
          await this.openReviewInViewer(rec.payload, rec.focus_seat ?? 0);
          return;
        }
      } catch {
        // Not a ReviewResultV1 JSON; fall through to MJAI/Tenhou parser
      }
    }

    try {
      this.parsedPaipu = parseMjaiJsonlText(trimmed, sourceName);
      this.autoSelectSeatForPaipu(this.parsedPaipu);
      this.autoSelectModel();
      const existing = this.existingReviewsForPaipu(this.parsedPaipu.paipu_id);
      if (existing.length > 0) {
        this.showToast(`이미 복기한 패보입니다 · ${existing.map((r) => r.model_version).join(', ')}`);
      } else {
        this.showToast(`${this.parsedPaipu.mode.toUpperCase()} 패보 로드 완료 · ${this.parsedPaipu.rounds.length}국`);
      }
    } catch (err) {
      this.parsedPaipu = null;
      this.paipuError = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  private async startLocalReview(): Promise<void> {
    if (!this.parsedPaipu || this.running) return;
    const targets = this.availableRunTargets().filter((t) => this.selectedTargetKeys.has(t.key));
    if (targets.length === 0) {
      this.runError = '복기할 로컬 모델을 1개 이상 선택해 주세요.';
      this.render();
      return;
    }

    this.running = true;
    this.runError = '';
    this.runStartedAt = performance.now();
    this.batchTargets = targets;
    this.batchIndex = 0;
    this.batchDoneKeys = new Set();
    this.progress = { stage: 'loading_model', completed: 0, total: 1, detail: '브라우저 저장소에서 모델 읽는 중…' };
    this.render();

    try {
      const seatsToAnalyze =
        this.selectedSeatsMode === 'all' ? undefined : [this.selectedSeatsMode];
      const completedReviews: ReviewResultV1[] = [];
      const bytesCache = new Map<string, Uint8Array>();

      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        this.batchIndex = i;
        this.progress = {
          stage: 'loading_model',
          completed: 0,
          total: 1,
          detail: `${target.title} 로드 중…`,
        };
        this.render();

        let weightsBytes = bytesCache.get(target.model.id);
        if (!weightsBytes) {
          weightsBytes = await loadModelBytes(target.model.id);
          bytesCache.set(target.model.id, weightsBytes);
        }

        const result =
          target.model.engine === 'miai'
            ? await runMiaiReview({
                paipu: this.parsedPaipu,
                modelBytes: weightsBytes,
                bot: target.bot ?? 'B',
                modelVersion: target.modelVersion,
                seatsToAnalyze,
                backend: this.selectedMiaiBackend,
                onProgress: (p) => {
                  this.progress = p;
                  this.render();
                },
              })
            : await runPrismReview({
                paipu: this.parsedPaipu,
                modelJson: target.model.modelJson ?? {},
                weightsBytes,
                modelVersion: target.modelVersion,
                seatsToAnalyze,
                onProgress: (p) => {
                  this.progress = p;
                  this.render();
                },
              });

        await saveReviewToLibrary(result, {
          focusSeat: this.focusSeat,
          sourceName: this.parsedPaipu.source_name,
        });
        completedReviews.push(result);
        this.batchDoneKeys.add(target.key);
        this.render();
      }

      const elapsed = ((performance.now() - this.runStartedAt) / 1000).toFixed(1);
      await this.refreshData();
      this.running = false;
      this.progress = null;
      this.batchTargets = [];
      this.batchDoneKeys = new Set();
      this.showToast(
        completedReviews.length > 1
          ? `${completedReviews.length}개 모델 비교 복기 완료 · ${elapsed}초`
          : `복기 완료 · ${elapsed}초`,
      );
      await this.openReviewInViewer(completedReviews[0], this.focusSeat);
    } catch (err) {
      this.running = false;
      this.progress = null;
      this.batchTargets = [];
      this.batchDoneKeys = new Set();
      this.runError = err instanceof Error ? err.message : String(err);
      this.render();
    }
  }

  // =========================================================================
  // View 2: Local Model Vault (OPFS / IndexedDB)
  // =========================================================================

  private renderModelManager(): void {
    const usageTxt =
      this.storageInfo.quotaBytes > 0
        ? `${fmtBytes(this.storageInfo.usageBytes)} / ${fmtBytes(this.storageInfo.quotaBytes)}`
        : fmtBytes(this.storageInfo.usageBytes);

    const listHtml = this.models.length
      ? `<div class="pr-model-list">
          ${this.models
            .map(
              (m) => `
            <div class="pr-model-item">
              <div class="pr-model-item-top">
                <div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">
                    <span class="pr-pill is-${m.engine}">${m.engine === 'prism' ? 'Epsilon-Prism' : 'Miai'}</span>
                    <span class="pr-pill is-${m.mode}">${m.mode.toUpperCase()}</span>
                    ${m.architecture ? `<span class="pr-pill">${esc(m.architecture)}</span>` : ''}
                    ${m.bots ? `<span class="pr-pill">봇: ${esc(m.bots.join('·'))}</span>` : ''}
                  </div>
                  <div class="pr-model-title">${esc(m.label)}</div>
                </div>
                <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-del-model="${esc(m.id)}">삭제</button>
              </div>
              <div class="pr-model-sub">
                ${esc(m.fileName)} · ${fmtBytes(m.sizeBytes)} · sha256:${esc(m.sha256.slice(0, 12))}
              </div>
              <div class="pr-model-sub">등록: ${fmtDate(m.uploadedAt)}</div>
            </div>
          `,
            )
            .join('')}
        </div>`
      : `<div class="pr-empty">등록된 로컬 모델이 없습니다.<br/>위 영역에 Epsilon-Prism 또는 Miai 모델 파일을 올려주세요.</div>`;

    const catalogHtml = OFFICIAL_MODEL_CATALOG.map((entry) => {
      const installed = isCatalogModelInstalled(entry, this.models);
      const isDownloading = this.downloadingId === entry.id;
      const pct =
        isDownloading && this.downloadTotal > 0
          ? Math.min(100, Math.round((this.downloadLoaded / this.downloadTotal) * 100))
          : 0;
      return `
        <div class="pr-catalog-item">
          <div class="pr-catalog-head">
            <div class="pr-catalog-badges">
              <span class="pr-pill is-${entry.engine}">${entry.engine === 'prism' ? 'Prism' : 'Miai'}</span>
              <span class="pr-pill is-${entry.mode}">${entry.mode.toUpperCase()}</span>
              ${entry.bots ? `<span class="pr-pill">${esc(entry.bots.join('·'))}</span>` : ''}
            </div>
            ${installed ? `<span class="pr-pill is-installed">설치됨</span>` : ''}
          </div>
          <div class="pr-catalog-title">${esc(entry.name)}</div>
          <div class="pr-catalog-meta">${esc(entry.repo)} · ${esc(entry.sizeLabel)}</div>
          ${
            isDownloading
              ? `
            <div class="pr-progress-track" style="margin:2px 0">
              <div class="pr-progress-fill" style="width:${pct}%"></div>
            </div>
            <div class="pr-progress-detail">
              <span>${fmtBytes(this.downloadLoaded)} / ${fmtBytes(this.downloadTotal || entry.sizeBytes)}</span>
              <span>${pct}%</span>
            </div>
          `
              : ''
          }
          <div class="pr-catalog-actions">
            <button
              type="button"
              class="pr-btn pr-btn-sm ${installed ? '' : 'pr-btn-primary'}"
              data-dl-catalog="${esc(entry.id)}"
              ${this.modelBusy ? 'disabled' : ''}
            >
              ${SVG_DOWNLOAD}
              <span>${isDownloading ? '받는 중…' : installed ? '다시 받기' : '바로 받기'}</span>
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
      `;
    }).join('');

    this.root.innerHTML = `
      <section class="pr-card" style="margin-bottom:20px">
        <div class="pr-card-head">
          <h2>공식 모델 바로 받기</h2>
          <span class="pr-pill">${esc(this.storageInfo.backend)} · ${esc(usageTxt)}</span>
        </div>
        <div class="pr-catalog-grid">${catalogHtml}</div>
        ${this.modelError ? `<div class="pr-error">${esc(this.modelError)}</div>` : ''}
      </section>

      <section class="pr-card" style="margin-bottom:20px">
        <div class="pr-card-head">
          <h2>직접 파일 올리기</h2>
        </div>

        <div class="pr-dropzone" id="pr-model-drop" tabindex="0" role="button">
          <div class="pr-dropzone-icon">${SVG_UPLOAD}</div>
          <div class="pr-dropzone-title">
            ${this.modelBusy && !this.downloadingId ? '모델 저장 중…' : '모델 파일을 끌어다 놓거나 아래 버튼으로 선택하세요'}
          </div>
          <div class="pr-dropzone-sub">
            <strong>Epsilon-Prism</strong> · <code>.zip</code> 또는 <code>model.json</code> + <code>weights.bin</code> 폴더<br />
            <strong>Miai</strong> · <code>.safetensors</code> 파일
          </div>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:14px">
          <button type="button" class="pr-btn pr-btn-primary" id="pr-pick-prism-zip" ${this.modelBusy ? 'disabled' : ''}>
            Prism ZIP 등록
          </button>
          <button type="button" class="pr-btn" id="pr-pick-prism-dir" ${this.modelBusy ? 'disabled' : ''}>
            Prism 폴더 등록
          </button>
          <button type="button" class="pr-btn pr-btn-primary" id="pr-pick-miai-file" ${this.modelBusy ? 'disabled' : ''}>
            Miai 등록
          </button>
          <input type="file" id="pr-input-prism-zip" accept=".zip" multiple hidden />
          <input type="file" id="pr-input-prism-dir" webkitdirectory multiple hidden />
          <input type="file" id="pr-input-miai" accept=".safetensors,.mikiri" multiple hidden />
        </div>

        <div class="pr-guide-box">
          올린 모델과 내려받은 모델은 브라우저 로컬 저장소에만 보관되며 외부 서버로 전송되지 않습니다.
        </div>
      </section>

      <section class="pr-card">
        <div class="pr-card-head">
          <h2>등록된 모델 · ${this.models.length}</h2>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-back-to-review">복기 화면으로 →</button>
        </div>
        ${listHtml}
      </section>
    `;

    document.getElementById('pr-back-to-review')?.addEventListener('click', () => this.switchView('review'));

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
      if (files.length) void this.handleModelImport(() => importAnyModelFiles(files));
    });

    const prismZipIn = document.getElementById('pr-input-prism-zip') as HTMLInputElement | null;
    const prismDirIn = document.getElementById('pr-input-prism-dir') as HTMLInputElement | null;
    const miaiIn = document.getElementById('pr-input-miai') as HTMLInputElement | null;

    document.getElementById('pr-pick-prism-zip')?.addEventListener('click', () => prismZipIn?.click());
    document.getElementById('pr-pick-prism-dir')?.addEventListener('click', () => prismDirIn?.click());
    document.getElementById('pr-pick-miai-file')?.addEventListener('click', () => miaiIn?.click());

    prismZipIn?.addEventListener('change', () => {
      const files = Array.from(prismZipIn.files || []);
      prismZipIn.value = '';
      if (files.length) void this.handleModelImport(() => importAnyModelFiles(files));
    });
    prismDirIn?.addEventListener('change', () => {
      const files = Array.from(prismDirIn.files || []);
      prismDirIn.value = '';
      if (files.length) void this.handleModelImport(async () => [await importPrismModelFiles(files)]);
    });
    miaiIn?.addEventListener('change', () => {
      const files = Array.from(miaiIn.files || []);
      miaiIn.value = '';
      if (files.length) {
        void this.handleModelImport(async () => {
          const out: StoredModelMeta[] = [];
          for (const f of files) out.push(await importMiaiModelFile(f));
          return out;
        });
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-dl-catalog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = OFFICIAL_MODEL_CATALOG.find((c) => c.id === btn.dataset.dlCatalog);
        if (entry) void this.handleCatalogDownload(entry);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-model]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delModel;
        if (!id) return;
        await deleteStoredModel(id);
        await this.refreshData();
        this.showToast('로컬 모델을 저장소에서 삭제했습니다.');
        this.render();
      });
    });
  }

  private async handleCatalogDownload(entry: CatalogModelEntry): Promise<void> {
    if (this.modelBusy) return;
    this.modelBusy = true;
    this.downloadingId = entry.id;
    this.downloadLoaded = 0;
    this.downloadTotal = entry.sizeBytes;
    this.modelError = '';
    this.render();
    let lastPaint = 0;
    try {
      const added = await downloadCatalogModelToVault(entry, (p) => {
        this.downloadLoaded = p.loaded;
        this.downloadTotal = p.total;
        const now = performance.now();
        if (now - lastPaint > 120) {
          lastPaint = now;
          this.render();
        }
      });
      await this.refreshData();
      this.modelBusy = false;
      this.downloadingId = '';
      this.showToast(`${entry.name} 설치 완료 · ${added.length}개 등록`);
    } catch (err) {
      this.modelBusy = false;
      this.downloadingId = '';
      this.modelError = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  private async handleModelImport(importer: () => Promise<StoredModelMeta[]>): Promise<void> {
    this.modelBusy = true;
    this.modelError = '';
    this.render();
    try {
      const added = await importer();
      await this.refreshData();
      this.modelBusy = false;
      this.showToast(`모델 ${added.length}개 등록 완료`);
    } catch (err) {
      this.modelBusy = false;
      this.modelError = err instanceof Error ? err.message : String(err);
    }
    this.render();
  }

  // =========================================================================
  // View 3: IndexedDB Local Review Library
  // =========================================================================

  private renderLibrary(): void {
    const filtered = this.library.filter(
      (item) => this.libModeFilter === 'all' || item.mode === this.libModeFilter,
    );

    const modelsPerPaipu = new Map<string, number>();
    for (const item of this.library) {
      modelsPerPaipu.set(item.paipu_id, (modelsPerPaipu.get(item.paipu_id) ?? 0) + 1);
    }

    const rowsHtml = filtered.length
      ? `
        <div class="pr-lib-table-wrap">
          <table class="pr-lib-table">
            <thead>
              <tr>
                <th>일시</th>
                <th>패보 / 참가자</th>
                <th>모드</th>
                <th>모델</th>
                <th>등급 · 레이팅</th>
                <th>일치율</th>
                <th>작업</th>
              </tr>
            </thead>
            <tbody>
              ${filtered
                .map((item) => {
                  const multiCnt = modelsPerPaipu.get(item.paipu_id) ?? 1;
                  return `
                <tr>
                  <td style="white-space:nowrap" class="pr-muted">${fmtDate(item.created_at)}</td>
                  <td>
                    <div style="font-weight:700">${esc(item.source_name)}</div>
                    <div class="pr-muted" style="font-size:0.84rem">${esc(item.seat_names.join(' · '))} · ${item.round_count}국</div>
                  </td>
                  <td><span class="pr-pill is-${item.mode}">${item.mode.toUpperCase()}</span></td>
                  <td>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
                      <span class="pr-pill is-${item.engine}">${esc(item.model_version)}</span>
                      ${multiCnt > 1 ? `<span class="pr-pill is-installed">${multiCnt}모델 비교</span>` : ''}
                    </div>
                  </td>
                  <td>
                    ${item.summary_grade ? `<span class="ai-grade-badge is-sm">${esc(item.summary_grade)}</span> ` : ''}
                    <strong>${item.summary_rating != null ? item.summary_rating.toFixed(1) : '-'}</strong>
                  </td>
                  <td>${item.summary_match_rate != null ? `${item.summary_match_rate.toFixed(1)}%` : '-'}</td>
                  <td>
                    <div class="pr-row-actions">
                      <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-open-rev="${esc(item.id)}">${multiCnt > 1 ? '비교 열기' : '열기'}</button>
                      ${item.paipu_url ? `<button type="button" class="pr-btn pr-btn-sm" data-copy-link="${esc(item.paipu_url)}" title="${esc(item.paipu_url)}">링크</button>` : ''}
                      <button type="button" class="pr-btn pr-btn-sm" data-export-rev="${esc(item.id)}">JSON</button>
                      <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-del-rev="${esc(item.id)}">삭제</button>
                    </div>
                  </td>
                </tr>
              `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `
      : `<div class="pr-empty">저장된 로컬 복기 기록이 없습니다.<br/>[새 복기] 탭에서 패보를 분석하면 자동으로 이 라이브러리에 보관됩니다.</div>`;

    this.root.innerHTML = `
      <section class="pr-card">
        <div class="pr-card-head">
          <h2>복기 기록 · ${filtered.length}</h2>
          <div class="pr-row-actions">
            <div class="seg" role="tablist">
              <button type="button" class="seg-btn ${this.libModeFilter === 'all' ? 'active' : ''}" data-lib-filter="all">전체</button>
              <button type="button" class="seg-btn ${this.libModeFilter === '4p' ? 'active' : ''}" data-lib-filter="4p">4인</button>
              <button type="button" class="seg-btn ${this.libModeFilter === '3p' ? 'active' : ''}" data-lib-filter="3p">3인</button>
            </div>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-import-review-btn">JSON 가져오기</button>
            <input type="file" id="pr-import-review-file" accept=".json" hidden />
          </div>
        </div>
        ${rowsHtml}
      </section>
    `;

    document.querySelectorAll<HTMLButtonElement>('[data-lib-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.libModeFilter = btn.dataset.libFilter as 'all' | '4p' | '3p';
        this.render();
      });
    });

    const impInput = document.getElementById('pr-import-review-file') as HTMLInputElement | null;
    document.getElementById('pr-import-review-btn')?.addEventListener('click', () => impInput?.click());
    impInput?.addEventListener('change', async () => {
      const f = impInput.files?.[0];
      impInput.value = '';
      if (f) await this.handlePaipuFile(f);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-open-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.openRev;
        if (!id) return;
        const rec = await loadLibraryReview(id);
        if (!rec) {
          this.showToast('복기 기록을 찾을 수 없습니다.');
          return;
        }
        await this.openReviewInViewer(rec.payload, rec.focus_seat ?? 0);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-copy-link]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const link = btn.dataset.copyLink;
        if (!link) return;
        void navigator.clipboard.writeText(link).then(
          () => this.showToast(`패보 링크 복사됨: ${link}`),
          () => this.showToast('클립보드 복사에 실패했습니다.'),
        );
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-export-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.exportRev;
        if (!id) return;
        const rec = await loadLibraryReview(id);
        if (rec) exportReviewJsonFile(rec);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delRev;
        if (!id) return;
        await deleteLibraryReview(id);
        await this.refreshData();
        this.showToast('복기 기록을 삭제했습니다.');
        this.render();
      });
    });
  }

  // =========================================================================
  // View 4: Blunder Collection (악수 모음) + Multi-Nickname Manager
  // =========================================================================

  private renderBlunders(): void {
    const items = this.filteredBlunders();
    const unaddedKnown = this.knownSeatNames
      .filter((name) => !matchesUserNickname(name, this.userNicknames))
      .slice(0, 8);

    const nickChipsHtml = this.userNicknames.length
      ? this.userNicknames
          .map(
            (n) => `
          <span class="pr-nick-chip">
            <span>${esc(n)}</span>
            <button type="button" data-del-nick="${esc(n)}" aria-label="${esc(n)} 삭제">×</button>
          </span>
        `,
          )
          .join('')
      : `<span class="pr-muted" style="font-size:0.88rem">등록된 닉네임이 없습니다. 본계정·부계정 닉네임을 등록하면 내 악수만 모아보고 새 복기 시 내 자리도 자동 선택됩니다.</span>`;

    const suggestHtml = unaddedKnown.length
      ? `
        <div class="pr-nick-chips">
          <span class="pr-muted" style="font-size:0.82rem">복기 기록에서 발견:</span>
          ${unaddedKnown
            .map(
              (n) => `<button type="button" class="pr-nick-suggest-btn" data-add-nick="${esc(n)}">+ ${esc(n)}</button>`,
            )
            .join('')}
        </div>
      `
      : '';

    const sevLabel = (sev: BlunderEntry['severity'], dealIn: boolean) => {
      if (sev === 'critical') return dealIn ? '치명적 · 방총' : '치명적';
      if (sev === 'major') return '대악수';
      return '악수';
    };

    const cardsHtml = items.length
      ? `
        <div class="pr-blunder-list">
          ${items
            .slice(0, 120)
            .map((b) => {
              const handHtml =
                b.hand
                  .map((t) => `<img class="pr-mini-tile" src="${tileSvgPath(t)}" alt="${esc(t)}" />`)
                  .join('') +
                (b.drawn
                  ? `<img class="pr-mini-tile is-drawn" src="${tileSvgPath(b.drawn)}" alt="${esc(b.drawn)}" />`
                  : '');
              return `
                <article class="pr-blunder-card">
                  <div class="pr-blunder-top">
                    <div class="pr-blunder-badges">
                      <span class="pr-sev-pill is-${b.severity}">${sevLabel(b.severity, b.ledToDealIn)}</span>
                      <span class="pr-pill is-${b.mode}">${b.mode.toUpperCase()}</span>
                      <span class="pr-pill is-${b.engine}">${esc(b.modelVersion)}</span>
                      ${b.consensusModels.length > 1 ? `<span class="pr-pill is-installed">${b.consensusModels.length}모델 공통</span>` : ''}
                    </div>
                  </div>
                  <div class="pr-blunder-meta">
                    <strong>${esc(b.seatName)}</strong>
                    <span>· ${esc(formatRoundLabel(b.roundNo, b.honba))} · ${b.turn}순</span>
                    <span>· ${esc(b.sourceName)}</span>
                  </div>
                  ${handHtml ? `<div class="pr-mini-hand">${handHtml}</div>` : ''}
                  <div class="pr-blunder-compare">
                    <span class="pr-move-box is-actual">
                      <span class="pr-muted">실제</span>
                      ${renderActionChip(b.actual)}
                    </span>
                    <span class="pr-muted">→</span>
                    <span class="pr-move-box is-best">
                      <span class="pr-muted">AI 최선</span>
                      ${renderActionChip(b.best)}
                    </span>
                  </div>
                  <div class="pr-blunder-actions">
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-jump-blunder="${esc(b.key)}">해당 국면 열기</button>
                    <button type="button" class="pr-btn pr-btn-sm" data-quiz-blunder="${esc(b.key)}">퀴즈로 풀기</button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `
      : `<div class="pr-empty">${
          this.allBlunders.length === 0
            ? '저장된 복기 기록에 악수가 없습니다. 새 복기에서 패보를 분석해 보세요.'
            : '현재 필터 조건에 해당하는 악수가 없습니다.'
        }</div>`;

    this.root.innerHTML = `
      <section class="pr-card" style="margin-bottom:20px">
        <div class="pr-card-head">
          <h2>내 닉네임 · 부계정 관리</h2>
          <span class="pr-pill">${this.userNicknames.length}개 등록</span>
        </div>
        <div class="pr-nick-bar">
          <div class="pr-input-row">
            <input type="text" id="pr-nick-input" class="pr-input" placeholder="본계정 또는 부계정 닉네임 입력" />
            <button type="button" class="pr-btn pr-btn-primary" id="pr-add-nick-btn">닉네임 추가</button>
          </div>
          <div class="pr-nick-chips">${nickChipsHtml}</div>
          ${suggestHtml}
        </div>
      </section>

      <section class="pr-card">
        <div class="pr-card-head">
          <h2>악수 모음 · ${items.length}</h2>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-start-filtered-quiz" ${items.length === 0 ? 'disabled' : ''}>
            이 조건으로 퀴즈 풀기 →
          </button>
        </div>

        <div class="pr-filter-bar">
          <div class="pr-filter-group">
            ${
              this.userNicknames.length > 0
                ? `
              <div class="seg" role="tablist">
                <button type="button" class="seg-btn ${this.blunderOnlyMine ? 'active' : ''}" data-bl-mine="1">내 닉네임만</button>
                <button type="button" class="seg-btn ${!this.blunderOnlyMine ? 'active' : ''}" data-bl-mine="0">전체 좌석</button>
              </div>
            `
                : ''
            }
            <div class="seg" role="tablist">
              <button type="button" class="seg-btn ${this.blunderModeFilter === 'all' ? 'active' : ''}" data-bl-mode="all">전체</button>
              <button type="button" class="seg-btn ${this.blunderModeFilter === '4p' ? 'active' : ''}" data-bl-mode="4p">4인</button>
              <button type="button" class="seg-btn ${this.blunderModeFilter === '3p' ? 'active' : ''}" data-bl-mode="3p">3인</button>
            </div>
            <div class="seg" role="tablist">
              <button type="button" class="seg-btn ${this.blunderSevFilter === 'all' ? 'active' : ''}" data-bl-sev="all">전체 악수</button>
              <button type="button" class="seg-btn ${this.blunderSevFilter === 'major' ? 'active' : ''}" data-bl-sev="major">대악수 · 치명적</button>
              <button type="button" class="seg-btn ${this.blunderSevFilter === 'consensus' ? 'active' : ''}" data-bl-sev="consensus">공통 악수</button>
            </div>
          </div>
          <div class="seg" role="tablist">
            <button type="button" class="seg-btn ${this.blunderSort === 'recent' ? 'active' : ''}" data-bl-sort="recent">최신순</button>
            <button type="button" class="seg-btn ${this.blunderSort === 'loss' ? 'active' : ''}" data-bl-sort="loss">손실 큰 순</button>
          </div>
        </div>

        ${cardsHtml}
      </section>
    `;

    const nickInput = document.getElementById('pr-nick-input') as HTMLInputElement | null;
    const submitNick = () => {
      const val = (nickInput?.value || '').trim();
      if (!val) return;
      this.userNicknames = addUserNickname(val);
      this.blunderOnlyMine = true;
      this.showToast(`닉네임 등록: ${val}`);
      this.render();
    };
    document.getElementById('pr-add-nick-btn')?.addEventListener('click', submitNick);
    nickInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitNick();
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-add-nick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.addNick;
        if (!val) return;
        this.userNicknames = addUserNickname(val);
        this.blunderOnlyMine = true;
        this.showToast(`닉네임 등록: ${val}`);
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-nick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.delNick;
        if (!val) return;
        this.userNicknames = removeUserNickname(val);
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-bl-mine]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.blunderOnlyMine = btn.dataset.blMine === '1';
        this.render();
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-bl-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.blunderModeFilter = btn.dataset.blMode as 'all' | '4p' | '3p';
        this.render();
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-bl-sev]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.blunderSevFilter = btn.dataset.blSev as 'all' | 'major' | 'consensus';
        this.render();
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-bl-sort]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.blunderSort = btn.dataset.blSort as 'recent' | 'loss';
        this.render();
      });
    });

    document.getElementById('pr-start-filtered-quiz')?.addEventListener('click', () => {
      this.quizDeck = this.filteredBlunders();
      this.quizIdx = 0;
      this.view = 'quiz';
      this.updateNavBadges();
      void this.renderQuiz();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-jump-blunder]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const entry = items.find((x) => x.key === btn.dataset.jumpBlunder);
        if (!entry) return;
        const rec = await loadLibraryReview(entry.reviewId);
        if (!rec) return;
        await this.openReviewInViewer(rec.payload, entry.seat, {
          roundIdx: entry.roundIdx,
          stepIdx: entry.stepIdx,
        });
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-quiz-blunder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = items.findIndex((x) => x.key === btn.dataset.quizBlunder);
        if (idx < 0) return;
        this.quizDeck = [...items];
        this.quizIdx = idx;
        this.view = 'quiz';
        this.updateNavBadges();
        void this.renderQuiz();
      });
    });
  }

  // =========================================================================
  // View 5: Interactive Blunder Quiz (퀴즈)
  // =========================================================================

  private async renderQuiz(): Promise<void> {
    const basePool = this.allBlunders;
    const availableModels = Array.from(
      new Set(basePool.flatMap((b) => (b.consensusModels.length ? b.consensusModels : [b.modelVersion]))),
    ).sort();
    const availableGames = Array.from(
      new Map(basePool.map((b) => [b.paipuId, { paipuId: b.paipuId, label: `${b.mode.toUpperCase()} · ${b.sourceName}` }])).values(),
    );

    if (!this.quizDeck.length) {
      this.quizDeck = this.filteredQuizDeck();
      this.quizIdx = 0;
    }

    const total = this.quizDeck.length;
    const acc =
      this.quizStats.answered > 0
        ? `${Math.round((this.quizStats.correct / this.quizStats.answered) * 100)}%`
        : '-';

    const catLabels: Record<string, string> = {
      all: '전체 종류',
      discard: '타패',
      riichi: '리치',
      call: '후로',
      dealin: '방총',
    };
    const sevPillLabel = (sev: string) =>
      sev === 'critical' ? '치명적' : sev === 'major' ? '대악수' : '악수';

    const filterPanelHtml = `
      <div class="pr-quiz-filters">
        ${
          this.userNicknames.length > 0
            ? `
          <div class="seg" role="tablist">
            <button type="button" class="seg-btn ${this.blunderOnlyMine ? 'active' : ''}" data-qz-mine="1">내 닉네임</button>
            <button type="button" class="seg-btn ${!this.blunderOnlyMine ? 'active' : ''}" data-qz-mine="0">전체</button>
          </div>
        `
            : ''
        }
        <div class="seg" role="tablist">
          <button type="button" class="seg-btn ${this.blunderModeFilter === 'all' ? 'active' : ''}" data-qz-mode="all">전체</button>
          <button type="button" class="seg-btn ${this.blunderModeFilter === '4p' ? 'active' : ''}" data-qz-mode="4p">4P</button>
          <button type="button" class="seg-btn ${this.blunderModeFilter === '3p' ? 'active' : ''}" data-qz-mode="3p">3P</button>
        </div>
        <div class="seg" role="tablist">
          <button type="button" class="seg-btn ${this.blunderSevFilter === 'all' ? 'active' : ''}" data-qz-sev="all">전체 등급</button>
          <button type="button" class="seg-btn ${this.blunderSevFilter === 'major' ? 'active' : ''}" data-qz-sev="major">대악수+</button>
          <button type="button" class="seg-btn ${this.blunderSevFilter === 'consensus' ? 'active' : ''}" data-qz-sev="consensus">공통 악수</button>
        </div>
        <select id="pr-qz-cat-sel" class="pr-select pr-select-sm" aria-label="종류 필터">
          ${(['all', 'discard', 'riichi', 'call', 'dealin'] as const)
            .map((k) => `<option value="${k}" ${this.quizCatFilter === k ? 'selected' : ''}>${catLabels[k]}</option>`)
            .join('')}
        </select>
        ${
          availableModels.length > 1
            ? `
          <select id="pr-qz-model-sel" class="pr-select pr-select-sm" aria-label="모델 필터">
            <option value="all" ${this.quizModelFilter === 'all' ? 'selected' : ''}>전체 모델</option>
            ${availableModels.map((mv) => `<option value="${esc(mv)}" ${this.quizModelFilter === mv ? 'selected' : ''}>${esc(mv)}</option>`).join('')}
          </select>
        `
            : ''
        }
        ${
          availableGames.length > 1
            ? `
          <select id="pr-qz-game-sel" class="pr-select pr-select-sm" aria-label="대국 필터">
            <option value="all" ${this.quizPaipuFilter === 'all' ? 'selected' : ''}>전체 대국 (${availableGames.length})</option>
            ${availableGames.map((g) => `<option value="${esc(g.paipuId)}" ${this.quizPaipuFilter === g.paipuId ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
          </select>
        `
            : ''
        }
      </div>
    `;

    const bindFilterControls = () => {
      const rebuildDeck = () => {
        this.quizDeck = this.filteredQuizDeck();
        this.quizIdx = 0;
        void this.renderQuiz();
      };
      document.querySelectorAll<HTMLButtonElement>('[data-qz-mine]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.blunderOnlyMine = btn.dataset.qzMine === '1';
          rebuildDeck();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.blunderModeFilter = (btn.dataset.qzMode as 'all' | '4p' | '3p') || 'all';
          rebuildDeck();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-sev]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.blunderSevFilter = (btn.dataset.qzSev as 'all' | 'major' | 'consensus') || 'all';
          rebuildDeck();
        });
      });
      document.getElementById('pr-qz-cat-sel')?.addEventListener('change', (ev) => {
        this.quizCatFilter = ((ev.target as HTMLSelectElement).value as 'all' | 'discard' | 'riichi' | 'call' | 'dealin') || 'all';
        rebuildDeck();
      });
      document.getElementById('pr-qz-model-sel')?.addEventListener('change', (ev) => {
        this.quizModelFilter = (ev.target as HTMLSelectElement).value || 'all';
        rebuildDeck();
      });
      document.getElementById('pr-qz-game-sel')?.addEventListener('change', (ev) => {
        this.quizPaipuFilter = (ev.target as HTMLSelectElement).value || 'all';
        rebuildDeck();
      });
    };

    if (total === 0) {
      detachActiveViewer();
      this.root.innerHTML = `
        <section class="pr-card">
          <div class="pr-card-head">
            <h2>악수 퀴즈</h2>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-quiz-goto-blunders">악수 모음 · 닉네임 설정</button>
          </div>
          ${filterPanelHtml}
          <div class="pr-empty">
            조건에 맞는 악수 문제가 없습니다.<br />
            필터를 완화하거나 복기 기록을 추가해 보세요.
          </div>
        </section>
      `;
      bindFilterControls();
      document.getElementById('pr-quiz-goto-blunders')?.addEventListener('click', () => this.switchView('blunders'));
      return;
    }

    this.quizIdx = ((this.quizIdx % total) + total) % total;
    const item = this.quizDeck[this.quizIdx];

    const pickerHtml = this.quizPickerOpen
      ? `
        <div class="pr-quiz-picker">
          <div class="pr-quiz-picker-head">
            <strong>문제 목록 (${total})</strong>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-picker-close">닫기</button>
          </div>
          <div class="pr-quiz-picker-grid">
            ${this.quizDeck
              .map(
                (q, idx) => `
              <button type="button" class="pr-quiz-pick-item ${idx === this.quizIdx ? 'is-active' : ''}" data-qz-jump="${idx}">
                <div class="pr-quiz-pick-top">
                  <span class="pr-quiz-pick-no">#${idx + 1}</span>
                  <span class="pr-pill is-${q.mode}">${q.mode.toUpperCase()}</span>
                  <span class="pr-sev-pill is-${q.severity}">${sevPillLabel(q.severity)}</span>
                  ${q.ledToDealIn ? '<span class="pr-sev-pill is-critical">방총</span>' : ''}
                </div>
                <div class="pr-quiz-pick-meta">
                  <strong>${esc(formatRoundLabel(q.roundNo, q.honba))}</strong>
                  <span>${q.turn}순 · ${esc(q.seatName)}</span>
                </div>
                <div class="pr-quiz-pick-sub">${esc(q.sourceName)} · ${esc(q.modelVersion)}</div>
              </button>
            `,
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    this.root.innerHTML = `
      <div class="pr-quiz-bar">
        <div class="pr-quiz-bar-top">
          <div class="pr-quiz-stats">
            <span class="pr-pill is-${item.mode}">${item.mode.toUpperCase()}</span>
            <strong>${this.quizIdx + 1} / ${total}</strong>
            <span>· ${esc(item.seatName)} · ${esc(formatRoundLabel(item.roundNo, item.honba))} ${item.turn}순</span>
            <span>· 정답률 <strong id="pr-qz-acc">${acc}</strong></span>
            <span>· 연속 <strong id="pr-qz-streak">${this.quizStats.streak}</strong></span>
            <span>· 최고 <strong id="pr-qz-best">${this.quizStats.bestStreak}</strong></span>
          </div>
          <div class="pr-row-actions">
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-prev" ${total <= 1 ? 'disabled' : ''}>◀ 이전</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-next" ${total <= 1 ? 'disabled' : ''}>다음 ▶</button>
            <button type="button" class="pr-btn pr-btn-sm ${this.quizPickerOpen ? 'pr-btn-primary' : ''}" id="pr-qz-toggle-picker">문제 고르기 (${total})</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-shuffle">랜덤 섞기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-open-full">전체 복기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-reset-stats">점수 초기화</button>
          </div>
        </div>
        ${filterPanelHtml}
      </div>
      ${pickerHtml}
      <div class="pr-viewer-wrap" id="pr-quiz-mount"></div>
    `;

    bindFilterControls();

    document.getElementById('pr-qz-prev')?.addEventListener('click', () => {
      this.quizIdx = (this.quizIdx - 1 + total) % total;
      void this.renderQuiz();
    });
    document.getElementById('pr-qz-next')?.addEventListener('click', () => {
      this.quizIdx = (this.quizIdx + 1) % total;
      void this.renderQuiz();
    });
    document.getElementById('pr-qz-toggle-picker')?.addEventListener('click', () => {
      this.quizPickerOpen = !this.quizPickerOpen;
      void this.renderQuiz();
    });
    document.getElementById('pr-qz-picker-close')?.addEventListener('click', () => {
      this.quizPickerOpen = false;
      void this.renderQuiz();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-qz-jump]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qzJump);
        if (Number.isFinite(idx)) {
          this.quizIdx = idx;
          this.quizPickerOpen = false;
          void this.renderQuiz();
        }
      });
    });

    document.getElementById('pr-qz-shuffle')?.addEventListener('click', () => {
      const copy = [...this.quizDeck];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      this.quizDeck = copy;
      this.quizIdx = 0;
      void this.renderQuiz();
    });

    document.getElementById('pr-qz-reset-stats')?.addEventListener('click', () => {
      this.quizStats = resetQuizStats();
      this.showToast('퀴즈 점수를 초기화했습니다.');
      void this.renderQuiz();
    });

    const rec = await loadLibraryReview(item.reviewId);
    if (!rec) {
      this.showToast('해당 복기 기록을 찾을 수 없습니다.');
      return;
    }

    document.getElementById('pr-qz-open-full')?.addEventListener('click', () => {
      void this.openReviewInViewer(rec.payload, item.seat, {
        roundIdx: item.roundIdx,
        stepIdx: item.stepIdx,
      });
    });

    const companions: ReviewResultV1[] = [];
    for (const r of this.allRecords) {
      if (r.paipu_id === rec.payload.paipu_id && r.model_version !== rec.payload.model_version) {
        companions.push(r.payload);
      }
    }

    const mount = document.getElementById('pr-quiz-mount');
    if (!mount) return;

    await mountLocalReviewViewer({
      container: mount,
      review: rec.payload,
      focusSeat: item.seat,
      roundIdx: item.roundIdx,
      stepIdx: item.stepIdx,
      companions,
      embedQuiz: true,
      quizStreak: this.quizStats.streak,
      onAnswer: (gradeRes) => {
        const isWin = gradeRes.verdict === 'exact' || gradeRes.verdict === 'good';
        const { stats, prevStreak } = recordQuizResult(isWin);
        this.quizStats = stats;
        const accEl = document.getElementById('pr-qz-acc');
        const stEl = document.getElementById('pr-qz-streak');
        const bestEl = document.getElementById('pr-qz-best');
        if (accEl) accEl.textContent = `${Math.round((stats.correct / stats.answered) * 100)}%`;
        if (stEl) stEl.textContent = String(stats.streak);
        if (bestEl) bestEl.textContent = String(stats.bestStreak);
        return { streak: stats.streak, prevStreak };
      },
      onNext: () => {
        this.quizIdx = (this.quizIdx + 1) % this.quizDeck.length;
        void this.renderQuiz();
      },
      onPrev: () => {
        this.quizIdx = (this.quizIdx - 1 + this.quizDeck.length) % this.quizDeck.length;
        void this.renderQuiz();
      },
      onSkip: () => {
        this.quizIdx = (this.quizIdx + 1) % this.quizDeck.length;
        void this.renderQuiz();
      },
      getLang: () => this.lang,
      showToast: this.showToast,
      onBack: () => this.switchView('blunders'),
      onLibraryChanged: () => {
        void this.refreshData();
      },
    });
  }

  // =========================================================================
  // View 6: holo-tracker Review Viewer
  // =========================================================================

  private async openReviewInViewer(
    review: ReviewResultV1,
    focusSeat = 0,
    jump?: { roundIdx?: number; stepIdx?: number },
  ): Promise<void> {
    this.activeViewerArgs = { review, focusSeat, roundIdx: jump?.roundIdx, stepIdx: jump?.stepIdx };
    this.view = 'viewer';
    this.updateNavBadges();
    this.root.innerHTML = `<div class="pr-viewer-wrap" id="pr-viewer-mount"></div>`;
    const mount = document.getElementById('pr-viewer-mount')!;

    // Find companion reviews for the exact same paipu_id in IndexedDB (for side-by-side multi-model comparison!)
    const companions: ReviewResultV1[] = [];
    for (const item of this.library) {
      if (item.paipu_id === review.paipu_id && item.model_version !== review.model_version) {
        const full = await loadLibraryReview(item.id);
        if (full) companions.push(full.payload);
      }
    }

    try {
      await mountLocalReviewViewer({
        container: mount,
        review,
        focusSeat,
        roundIdx: jump?.roundIdx,
        stepIdx: jump?.stepIdx,
        companions,
        getLang: () => this.lang,
        showToast: this.showToast,
        onBack: () => this.switchView('library'),
        onLibraryChanged: () => {
          void this.refreshData();
        },
      });
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err));
      this.switchView('review');
    }
  }
}
