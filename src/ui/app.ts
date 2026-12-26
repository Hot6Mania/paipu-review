/**
 * Main application controller for paipu-review:
 *  - New Review (paipu-select JSONL / Tenhou JSON upload, seat & local model selector, live worker progress)
 *  - Local Model Vault (OPFS / IndexedDB storage for Epsilon-Prism & Miai local models)
 *  - Local Review Library (IndexedDB saved reviews, re-open, export/import JSON, delete)
 *  - Integrated holo-tracker Review Viewer (with Quiz Mode & Local What-If)
 */

import {
  buildEnrichedReviewRows,
  buildLibraryCsv,
  computeAiAnalytics,
  computeLibraryDashboard,
  detectPlatform,
  PLATFORM_LABELS,
  type EnrichedReviewRow,
  type LibraryFilterState,
  type LibrarySortKey,
  type PlatformId,
  type RoundLengthFilter,
} from '../engines/analytics.ts';
import {
  collectKnownSeatNames,
  extractBlundersFromRecords,
  extractQuizMomentsFromRecords,
  filterBlunders,
  filterQuizMoments,
  formatRoundLabel,
  type BlunderEntry,
  type QuizCategoryFilter,
  type QuizSeverityFilter,
  type QuizSituationFilter,
  type QuizTurnStageFilter,
} from '../engines/blunders.ts';
import { runMiaiReview } from '../engines/miaiRunner.ts';
import { runPrismReview } from '../engines/prismRunner.ts';
import { runPxrReview } from '../engines/pxrRunner.ts';
import { summarizeReviewSeats } from '../engines/summary.ts';
import type { GameMode, ReviewProgress, ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import { renderAnalyticsViewHtml, renderLibraryViewHtml } from './analyticsView.ts';
import {
  checkConvertApiHealth,
  convertPaipuUrlViaApi,
  getSavedConvertApiUrl,
  isLikelyPaipuUrlOrId,
  setSavedConvertApiUrl,
} from '../parsers/convertClient.ts';
import { parseMjaiJsonlText, recommendedMiaiBotForPaipu, type ParsedPaipu } from '../parsers/mjai.ts';
import {
  MAX_PAIPU_UPLOAD_BYTES,
  safeJsonParse,
  sanitizeImportedReview,
} from '../parsers/sanitize.ts';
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
  importPxrModelFile,
  listStoredModels,
  loadModelBytes,
} from '../storage/modelVault.ts';
import {
  getDesktopZoom,
  setDesktopZoom,
  stepDesktopZoom,
  subscribeDesktopZoom,
} from '../native/desktopBridge.ts';
import {
  checkNativeAndroidUpdate,
  getAndroidAppInfo,
  getNativeUpdateDownloadState,
  installNativeAndroidUpdate,
  isAndroidNativeApp,
  isDesktopNativeApp,
  isNativeApp,
  launchPendingNativeUpdateInstall,
  notifyNativeReviewComplete,
  openNativeOAuthUrl,
  registerNativeAuthHandler,
  startNativeBackgroundTask,
  stopNativeBackgroundTask,
  subscribeNativeUpdateState,
  updateNativeBackgroundTask,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
} from '../native/androidBridge.ts';
import { buildPrioritizedUpdateNotes } from '../native/updateNotes.ts';
import {
  buildSocialLoginUrl,
  captureAuthCallbackFromHash,
  exchangeAuthCode,
  fetchAuthProviders,
  fetchCurrentUser,
  getLastSyncAt,
  getSyncApiBase,
  installAutoCloudSyncListeners,
  logoutAllCloudDevices,
  logoutCloudAccount,
  requestLinkProviderUrl,
  setAuthToken,
  syncWithCloud,
  unlinkProvider,
  type AuthProviders,
  type CloudUser,
} from '../storage/cloudSync.ts';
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
  addUserNicknameEntries,
  getLibraryModelOrder,
  getPrimaryReviewModel,
  getQuizStats,
  getStatsOnlyMine,
  getUserDisplayName,
  getUserNicknameEntries,
  getUserNicknames,
  matchesUserNickname,
  NICKNAME_PLATFORMS,
  NICKNAME_PLATFORM_LABELS,
  normalizeNicknamePlatform,
  recordQuizResult,
  removeUserNickname,
  removeUserNicknameEntry,
  resetQuizStats,
  resolveEffectivePlayerName,
  setLibraryModelOrder,
  setPrimaryReviewModel,
  setStatsOnlyMine,
  setUserDisplayName,
  type NicknameEntry,
  type NicknamePlatform,
  type QuizStats,
} from '../storage/userProfile.ts';
import { clearViewerUrlParams, detachActiveViewer, mountLocalReviewViewer } from './viewerBridge.ts';
import { LivePlayController } from './playView.ts';
import {
  applyShellI18n,
  getLangLocked,
  getSavedLang,
  LANG_NATIVE_LABELS,
  normalizeLang,
  setLangLocked,
  setSavedLang,
  SHELL_NAV_LABELS,
  SUPPORTED_LANGS,
  translateDomTree,
  translateText,
  type AppLang,
} from './i18n.ts';
import { pathForView, titleForView, viewFromLocation, type AppView } from './routes.ts';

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
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function miaiModelVersionFor(mode: '4p' | '3p', bot: string): string {
  const b = bot.toLowerCase();
  return mode === '3p' ? `miai-3p-${b}` : `miai-${b}`;
}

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

const MIAI_BOT_TRAITS_4P: Record<string, string> = {
  B: '순수 자가학습 · 밸런스 (작혼 왕좌탁 유사 배분)',
  A: '순수 자가학습 · 1위 지향 (높은 1위 보상 배분)',
  C: '순수 자가학습 · 라스 회피 (천봉 봉황탁 7단 배분)',
  H: '자가학습 + 인간 기보 추가 학습 · 대인전 특화 (실험)',
};

const MIAI_BOT_TRAITS_3P: Record<string, string> = {
  B: '순수 자가학습 · 3마 밸런스',
  A: '순수 자가학습 · 3마 1위 지향',
  C: '순수 자가학습 · 3마 라스 회피',
};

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
  private lang: AppLang = getSavedLang();
  private langLocked: boolean = getLangLocked();
  private models: StoredModelMeta[] = [];
  private library: ReviewLibraryItem[] = [];
  private allRecords: StoredReviewRecord[] = [];
  private allBlunders: BlunderEntry[] = [];
  private allQuizMoments: BlunderEntry[] = [];
  private knownSeatNames: string[] = [];
  private userNicknames: string[] = getUserNicknames();
  private userNicknameEntries: NicknameEntry[] = getUserNicknameEntries();
  private accountNickPlatform: NicknamePlatform = 'majsoul';
  private editingAccountName = false;
  private primaryModel4p: string = getPrimaryReviewModel('4p');
  private primaryModel3p: string = getPrimaryReviewModel('3p');
  private libModelOrder4p: string[] = getLibraryModelOrder('4p');
  private libModelOrder3p: string[] = getLibraryModelOrder('3p');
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
  private completedBgReview: {
    result: ReviewResultV1;
    focusSeat: number;
    elapsed: string;
    count: number;
  } | null = null;
  private screenWakeLock: { release(): Promise<void> } | null = null;
  private runError = '';

  // Model manager state
  private modelBusy = false;
  private modelError = '';
  private downloadingId = '';
  private downloadLoaded = 0;
  private downloadTotal = 0;
  private downloadPhase: 'connecting' | 'downloading' | 'saving' = 'connecting';
  private batchDownloadTotal = 0;
  private batchDownloadIndex = 0;
  private availableAndroidUpdate: NativeUpdateInfo | null = null;
  private webAppDownloads: {
    androidUrl: string;
    androidVer: string;
    windowsUrl: string;
    windowsVer: string;
  } = {
    androidUrl: 'https://github.com/Hot6Mania/paipu-review/releases/latest',
    androidVer: '',
    windowsUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
    windowsVer: '',
  };
  private nativeUpdateDownloadState: NativeUpdateDownloadState | null = null;

  // Library filter & stats exclusion state
  private enrichedRows: EnrichedReviewRow[] = [];
  private excludedStatsIds = new Set<string>();
  private statsOnlyMine: boolean = getStatsOnlyMine();
  private libFilter: LibraryFilterState = {
    mode: 'all',
    modelVersion: 'all',
    platform: 'all',
    month: '',
    dateFrom: '',
    dateTo: '',
    roundLength: 'all',
    onlyMine: getStatsOnlyMine(),
    query: '',
    sort: 'recent',
  };
  private libFiltersOpen = false;
  private reviewModelDescOpen = false;
  private libPlayStyleMode: GameMode = '3p';

  // AI Analytics page state
  private anMode: GameMode = '3p';
  private anModelVersion = '';
  private anCompareActive = false;
  private anCompareA = '';
  private anCompareB = '';
  private anPlatform: 'all' | PlatformId = 'all';
  private anMonth = '';
  private anDateFrom = '';
  private anDateTo = '';
  private anRoundLength: RoundLengthFilter = 'all';
  private anOnlyMine: boolean = getStatsOnlyMine();
  private anTrendWindow = 30;
  private anBdSortKey = 'default';
  private anBdSortDir: 'asc' | 'desc' = 'desc';
  private anDivTab: 'confident' | 'risky' = 'confident';
  private anFiltersOpen = false;

  // Blunders & Quiz state
  private blunderTab: 'blunders' | 'bookmarks' = 'blunders';
  private blunderOnlyMine: boolean = getStatsOnlyMine();
  private blunderModeFilter: 'all' | '4p' | '3p' = 'all';
  private blunderSevFilter: 'all' | 'major' | 'consensus' = 'all';
  private blunderSort: 'recent' | 'loss' = 'recent';
  private quizStage: 'setup' | 'playing' = 'setup';
  private quizSource: 'all' | 'mine' | 'bookmarks' = 'mine';
  private quizSevFilter: QuizSeverityFilter = 'bad';
  private quizCatFilter: QuizCategoryFilter = 'all';
  private quizSitFilter: QuizSituationFilter = 'all';
  private quizTurnFilter: QuizTurnStageFilter = 'all';
  private quizSort: 'random' | 'loss' | 'recent' = 'random';
  private quizModelFilter = 'all';
  private quizPaipuFilter = 'all';
  private quizActivePreset = 'random';
  private quizPickerOpen = false;
  private quizDeck: BlunderEntry[] = [];
  private quizIdx = 0;
  private quizSessionLabel = '랜덤 악수';
  private quizSessionAnswered = 0;
  private quizSessionCorrect = 0;
  private quizStats: QuizStats = getQuizStats();

  // Cloud auth & sync state (optional — local mode always works without login)
  private cloudUser: CloudUser | null = null;
  private authProviders: AuthProviders = { discord: false, github: false };
  private cloudSyncing = false;
  private cloudLastSyncAt = getLastSyncAt();

  // Live AI match controller
  private livePlay: LivePlayController | null = null;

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
      this.lang = getSavedLang();
      this.langLocked = getLangLocked();
      const savedExcl = localStorage.getItem('pr_excluded_stats_v1');
      if (savedExcl) {
        const arr = JSON.parse(savedExcl);
        if (Array.isArray(arr)) this.excludedStatsIds = new Set(arr.map(String));
      }
    } catch {
      // ignore
    }
  }

  async init(): Promise<void> {
    const authCb = captureAuthCallbackFromHash();
    this.bindTopbar();
    window.addEventListener('paste', (ev: ClipboardEvent) => {
      if (this.view !== 'review' || this.convertingUrl) return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      const clip = (ev.clipboardData?.getData('text') || '').trim();
      if (!clip) return;
      if (isLikelyPaipuUrlOrId(clip)) {
        ev.preventDefault();
        this.paipuUrlInput = clip;
        if (this.convertApiUrl) {
          void this.handleConvertPaipuUrl();
        } else {
          this.render();
        }
      } else if (
        (clip.startsWith('{') && (clip.includes('"log"') || clip.includes('"type"'))) ||
        (clip.startsWith('[') && clip.includes('"type"'))
      ) {
        ev.preventDefault();
        void this.handlePaipuText(clip, 'pasted_paipu.jsonl');
      }
    });
    installAutoCloudSyncListeners(() => {
      this.cloudLastSyncAt = getLastSyncAt();
      this.updateAccountButton();
    });
    registerNativeAuthHandler((fragment) => {
      const p = new URLSearchParams(fragment.replace(/^#/, ''));
      const code = (p.get('auth_code') || '').trim();
      const tok = (p.get('auth_token') || '').trim();
      const linked = (p.get('auth_linked') || '').trim();
      const err = (p.get('auth_error') || '').trim();
      if (err) {
        this.showToast(`로그인 오류: ${err}`);
      } else if (linked) {
        this.view = 'account';
        this.showToast(`${linked === 'discord' ? 'Discord' : 'GitHub'} 계정이 연결되었습니다.`);
        void this.initCloudAccount(true);
      } else if (code) {
        void exchangeAuthCode(code)
          .then(() => this.initCloudAccount(true))
          .catch((e) => this.showToast(`로그인 오류: ${e instanceof Error ? e.message : String(e)}`));
      } else if (tok) {
        setAuthToken(tok);
        void this.initCloudAccount(true);
      }
    });
    if (authCb.code) {
      try {
        await exchangeAuthCode(authCb.code);
      } catch (e) {
        this.showToast(`로그인 오류: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await this.refreshData();
    window.addEventListener('popstate', () => {
      void this.handlePopState();
    });
    const initialView = authCb.linked
      ? 'account'
      : viewFromLocation(window.location.pathname, window.location.hash);
    const openedFromLink = await this.tryOpenReviewFromUrl(true);
    if (!openedFromLink) {
      this.switchView(initialView, { replaceHistory: true });
    }
    if (authCb.error) {
      this.showToast(`로그인 오류: ${authCb.error}`);
    } else if (authCb.linked) {
      this.showToast(
        `${authCb.linked === 'discord' ? 'Discord' : 'GitHub'} 계정이 연결되었습니다. 이제 두 방식 모두로 로그인할 수 있습니다.`,
      );
    }
    void this.initCloudAccount(Boolean(authCb.code || authCb.token || authCb.linked));
    if (isDesktopNativeApp()) {
      document.documentElement.dataset.desktopApp = '1';
      const zoomSeg = document.getElementById('pr-zoom-seg');
      const zoomOutBtn = document.getElementById('pr-zoom-out');
      const zoomResetBtn = document.getElementById('pr-zoom-reset');
      const zoomInBtn = document.getElementById('pr-zoom-in');
      const syncZoomLbl = (scale: number) => {
        if (zoomResetBtn) zoomResetBtn.textContent = `${Math.round(scale * 100)}%`;
      };
      zoomSeg?.classList.remove('hidden');
      syncZoomLbl(getDesktopZoom());
      subscribeDesktopZoom(syncZoomLbl);
      zoomOutBtn?.addEventListener('click', () => void stepDesktopZoom(-0.1));
      zoomResetBtn?.addEventListener('click', () => void setDesktopZoom(1.0));
      zoomInBtn?.addEventListener('click', () => void stepDesktopZoom(0.1));
    }

    if (isNativeApp()) {
      this.nativeUpdateDownloadState = getNativeUpdateDownloadState();
      subscribeNativeUpdateState((st) => this.handleNativeUpdateStateChange(st));
      void this.checkAndroidUpdateOnLaunch();
    } else {
      void this.loadWebAppDownloads();
    }
  }

  private async loadWebAppDownloads(): Promise<void> {
    const cacheKey = 'pr_gh_dl_cache_v3';
    let cachedFresh = false;
    try {
      const cachedRaw = sessionStorage.getItem(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as {
          ts: number;
          data: { androidUrl: string; androidVer: string; windowsUrl: string; windowsVer: string };
        };
        if (parsed?.data) {
          this.webAppDownloads = parsed.data;
          if (this.view === 'review') this.render();
          // Stale-while-revalidate: skip network only within 60 seconds
          if (Date.now() - parsed.ts < 60_000) {
            cachedFresh = true;
          }
        }
      }
    } catch {
      // ignore
    }
    if (cachedFresh) return;

    const cmpSemver = (a: string, b: string): number => {
      const pa = a.replace(/^(?:win-)?v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
      const pb = b.replace(/^(?:win-)?v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
      const n = Math.max(pa.length, pb.length);
      for (let i = 0; i < n; i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d !== 0) return d;
      }
      return 0;
    };

    type GhRel = {
      draft?: boolean;
      prerelease?: boolean;
      tag_name?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };

    const next = {
      androidUrl: 'https://github.com/Hot6Mania/paipu-review/releases/latest',
      androidVer: '',
      windowsUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
      windowsVer: '',
    };

    const inspectRelease = (rel: GhRel) => {
      if (rel.draft || rel.prerelease) return;
      const tag = String(rel.tag_name || '').trim();
      const assets = rel.assets || [];
      if (/^v\d+\.\d+\.\d+/.test(tag)) {
        const apk = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.apk'));
        if (apk?.browser_download_url && (!next.androidVer || cmpSemver(tag, next.androidVer) > 0)) {
          next.androidUrl = apk.browser_download_url;
          next.androidVer = tag;
        }
        const mirroredExe = assets.find((a) =>
          /^paipu-review-setup-win-v\d+\.\d+\.\d+.*\.exe$/i.test(String(a.name || '')),
        );
        if (mirroredExe?.browser_download_url) {
          const mv = String(mirroredExe.name || '').match(/win-(v\d+\.\d+\.\d+)/i);
          const cleanVer = mv ? mv[1] : '';
          if (cleanVer && (!next.windowsVer || cmpSemver(cleanVer, next.windowsVer) > 0)) {
            next.windowsUrl = mirroredExe.browser_download_url;
            next.windowsVer = cleanVer;
          }
        }
      }
      if (/^win-v\d+\.\d+\.\d+/.test(tag)) {
        const exe = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.exe'));
        const cleanVer = tag.replace(/^win-/, '');
        if (exe?.browser_download_url && (!next.windowsVer || cmpSemver(cleanVer, next.windowsVer) > 0)) {
          next.windowsUrl = exe.browser_download_url;
          next.windowsVer = cleanVer;
        }
      }
    };

    try {
      // Fast path: 1 request to `/releases/latest` (contains both APK and mirrored Windows EXE)
      const latestResp = await fetch(
        'https://api.github.com/repos/Hot6Mania/paipu-review/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' },
      );
      if (latestResp.ok) {
        inspectRelease((await latestResp.json()) as GhRel);
      }

      // Fallback only if either asset was missing from Latest
      if (!next.androidVer || !next.windowsVer) {
        for (let page = 1; page <= 3; page++) {
          const resp = await fetch(
            `https://api.github.com/repos/Hot6Mania/paipu-review/releases?per_page=100&page=${page}`,
            { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' },
          );
          if (!resp.ok) break;
          const releases = (await resp.json()) as GhRel[];
          if (!Array.isArray(releases) || releases.length === 0) break;
          for (const rel of releases) inspectRelease(rel);
          if (releases.length < 100 || (next.androidVer && next.windowsVer)) break;
        }
      }

      this.webAppDownloads = next;
      try {
        sessionStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: next }));
      } catch {
        // ignore
      }
      if (this.view === 'review') this.render();
    } catch {
      // keep existing or fallback URLs
    }
  }

  private handleNativeUpdateStateChange(st: NativeUpdateDownloadState): void {
    const prevState = this.nativeUpdateDownloadState?.state;
    this.nativeUpdateDownloadState = st;

    // Live-sync open update modal if present
    const modal = document.getElementById('pr-upd-modal');
    if (modal) {
      const targetVer = modal.getAttribute('data-upd-ver') || '';
      if (!targetVer || !st.version || targetVer === st.version) {
        const progBox = modal.querySelector('#pr-upd-prog') as HTMLElement | null;
        const fillEl = modal.querySelector('#pr-upd-fill') as HTMLElement | null;
        const statusEl = modal.querySelector('#pr-upd-status') as HTMLElement | null;
        const nowBtn = modal.querySelector('#pr-upd-now') as HTMLButtonElement | null;
        const laterBtn = modal.querySelector('#pr-upd-later') as HTMLButtonElement | null;
        if (st.state === 'downloading') {
          progBox?.classList.remove('hidden');
          if (fillEl) fillEl.style.width = `${st.progress}%`;
          if (statusEl) {
            statusEl.textContent = translateText(
              `APK 다운로드 중… ${st.progress}% · 앱을 내려도 백그라운드에서 계속 진행됩니다`,
              this.lang,
            );
          }
          if (nowBtn) {
            nowBtn.disabled = true;
            nowBtn.textContent = translateText('다운로드 중…', this.lang);
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('백그라운드로', this.lang);
          }
        } else if (st.state === 'ready' && st.ready) {
          progBox?.classList.remove('hidden');
          if (fillEl) fillEl.style.width = '100%';
          if (statusEl) statusEl.textContent = translateText('다운로드 완료 · 바로 설치할 수 있습니다.', this.lang);
          if (nowBtn) {
            nowBtn.disabled = false;
            nowBtn.textContent = translateText('지금 설치', this.lang);
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('나중에', this.lang);
          }
        } else if (st.state === 'error') {
          progBox?.classList.remove('hidden');
          if (statusEl) statusEl.textContent = translateText(`업데이트 실패: ${st.error || '다운로드 오류'}`, this.lang);
          if (nowBtn) {
            nowBtn.disabled = false;
            nowBtn.textContent = translateText('다시 시도', this.lang);
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('나중에', this.lang);
          }
        }
      }
    }

    // Live-sync Account view update card without full DOM thrashing on every percent
    if (this.view === 'account') {
      if (prevState !== st.state) {
        this.render();
      } else {
        const statusSpan = document.getElementById('pr-native-upd-status');
        if (statusSpan && st.state === 'downloading') {
          statusSpan.textContent = translateText(
            `v${st.version} 다운로드 중… ${st.progress}% (백그라운드 진행 중)`,
            this.lang,
          );
        }
      }
    }
  }

  private async checkAndroidUpdateOnLaunch(): Promise<void> {
    try {
      const info = await checkNativeAndroidUpdate();
      this.availableAndroidUpdate = info;
      if (this.view === 'account') this.render();
      if (!info.hasUpdate || !info.apkUrl) return;
      this.showAndroidUpdatePrompt(info);
    } catch {
      // Silent on offline / network failure at startup
    }
  }

  private showAndroidUpdatePrompt(info: NativeUpdateInfo): void {
    document.getElementById('pr-upd-modal')?.remove();
    const prioritized = buildPrioritizedUpdateNotes(info);
    const hasMulti = prioritized.length > 1;
    const hasMajorOrMinorBoost =
      hasMulti && prioritized.some((item) => item.tier === 'major' || item.tier === 'minor');

    const subtitleText = hasMulti
      ? `새 버전(v${info.latestVersion})까지 총 ${prioritized.length}개 버전의 변경사항이 있습니다.`
      : `새 버전(v${info.latestVersion})으로 업데이트 하시겠습니까?`;

    const changelogHtml = prioritized.length
      ? `
        <div class="pr-upd-changelog" aria-label="버전별 변경사항">
          ${prioritized
            .map((item) => {
              const badges: string[] = [];
              if (item.tier === 'major') {
                badges.push('<span class="pr-upd-badge is-major">대규모 업데이트</span>');
              } else if (item.tier === 'minor') {
                badges.push('<span class="pr-upd-badge is-minor">주요 업데이트</span>');
              }
              if (item.isLatest) {
                badges.push('<span class="pr-upd-badge is-latest">최신</span>');
              }
              const cardCls =
                item.tier === 'major'
                  ? 'pr-upd-ver-card is-major'
                  : item.tier === 'minor'
                    ? 'pr-upd-ver-card is-minor'
                    : 'pr-upd-ver-card';
              const itemsHtml = item.lines.length
                ? `<ul class="pr-upd-ver-list">${item.lines
                    .map((line) => `<li>${esc(line)}</li>`)
                    .join('')}</ul>`
                : `<p class="pr-upd-ver-empty">세부 변경사항 없음</p>`;
              return `
                <div class="${cardCls}">
                  <div class="pr-upd-ver-head">
                    <strong>v${esc(item.version)}</strong>
                    <div class="pr-upd-ver-badges">${badges.join('')}</div>
                  </div>
                  ${itemsHtml}
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : '';

    const curBgState = getNativeUpdateDownloadState() || this.nativeUpdateDownloadState;
    const isAlreadyDownloading =
      isAndroidNativeApp() &&
      curBgState?.state === 'downloading' &&
      curBgState.version === info.latestVersion;
    const isAlreadyReady =
      isAndroidNativeApp() &&
      curBgState?.state === 'ready' &&
      curBgState.ready &&
      curBgState.version === info.latestVersion;

    const backdrop = document.createElement('div');
    backdrop.id = 'pr-upd-modal';
    backdrop.className = 'pr-upd-backdrop';
    backdrop.setAttribute('data-upd-ver', info.latestVersion);
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', '앱 업데이트 안내');
    backdrop.innerHTML = `
      <div class="pr-upd-dialog">
        <div class="pr-upd-head">
          <strong>업데이트 버전이 있습니다</strong>
          <span class="pr-pill">v${esc(info.currentVersion)} → v${esc(info.latestVersion)}</span>
        </div>
        <div class="pr-upd-subrow">
          <p class="pr-upd-msg">${esc(subtitleText)}</p>
          ${hasMajorOrMinorBoost ? '<span class="pr-upd-priority-hint">주요 업데이트 우선 표시</span>' : ''}
        </div>
        ${changelogHtml}
        <div class="pr-upd-prog ${isAlreadyDownloading || isAlreadyReady ? '' : 'hidden'}" id="pr-upd-prog">
          <div class="pr-progress-track"><div class="pr-progress-fill" id="pr-upd-fill" style="width:${isAlreadyReady ? 100 : isAlreadyDownloading ? curBgState!.progress : 0}%"></div></div>
          <span class="pr-muted" id="pr-upd-status" style="font-size:0.82rem">${
            isAlreadyReady
              ? '다운로드 완료 · 바로 설치할 수 있습니다.'
              : isAlreadyDownloading
                ? `APK 다운로드 중… ${curBgState!.progress}% · 앱을 내려도 백그라운드에서 계속 진행됩니다`
                : '다운로드 준비 중…'
          }</span>
        </div>
        <div class="pr-upd-actions" id="pr-upd-actions">
          <button type="button" class="pr-btn" id="pr-upd-later">${isAlreadyDownloading ? '백그라운드로' : '나중에'}</button>
          <button type="button" class="pr-btn pr-btn-primary" id="pr-upd-now" ${isAlreadyDownloading ? 'disabled' : ''}>${
            isAlreadyReady ? '지금 설치' : isAlreadyDownloading ? '다운로드 중…' : '지금 업데이트'
          }</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);
    translateDomTree(backdrop, this.lang);

    let downloadingNow = isAlreadyDownloading;
    const close = () => backdrop.remove();
    const laterBtn = backdrop.querySelector('#pr-upd-later') as HTMLButtonElement | null;
    const nowBtn = backdrop.querySelector('#pr-upd-now') as HTMLButtonElement | null;
    const progBox = backdrop.querySelector('#pr-upd-prog') as HTMLElement | null;
    const fillEl = backdrop.querySelector('#pr-upd-fill') as HTMLElement | null;
    const statusEl = backdrop.querySelector('#pr-upd-status') as HTMLElement | null;

    const isCurrentlyDownloading = () => {
      if (isAndroidNativeApp()) {
        const live = getNativeUpdateDownloadState() || this.nativeUpdateDownloadState;
        if (live && live.version === info.latestVersion) {
          return live.state === 'downloading';
        }
      }
      return downloadingNow;
    };

    laterBtn?.addEventListener('click', () => {
      if (isCurrentlyDownloading() && isAndroidNativeApp()) {
        close();
        this.showToast('백그라운드에서 업데이트를 계속 다운로드합니다.');
        return;
      }
      close();
    });
    backdrop.addEventListener('click', (ev) => {
      if (ev.target !== backdrop) return;
      if (isCurrentlyDownloading() && isAndroidNativeApp()) {
        close();
        this.showToast('백그라운드에서 업데이트를 계속 다운로드합니다.');
      } else if (!isCurrentlyDownloading()) {
        close();
      }
    });

    nowBtn?.addEventListener('click', async () => {
      const liveState = getNativeUpdateDownloadState();
      if (
        isAndroidNativeApp() &&
        liveState?.state === 'ready' &&
        liveState.ready &&
        liveState.version === info.latestVersion
      ) {
        if (launchPendingNativeUpdateInstall()) {
          if (statusEl) statusEl.textContent = translateText('설치 화면을 여는 중…', this.lang);
          window.setTimeout(close, 600);
          return;
        }
      }

      downloadingNow = true;
      if (nowBtn) {
        nowBtn.disabled = true;
        nowBtn.textContent = translateText('다운로드 중…', this.lang);
      }
      if (laterBtn) {
        if (isAndroidNativeApp()) {
          laterBtn.disabled = false;
          laterBtn.textContent = translateText('백그라운드로', this.lang);
        } else {
          laterBtn.disabled = true;
        }
      }
      progBox?.classList.remove('hidden');
      const dlLabel = isDesktopNativeApp() ? '설치 파일 다운로드 중…' : 'APK 다운로드 중…';
      const bgHint = isAndroidNativeApp() ? ' · 앱을 내려도 백그라운드에서 계속 진행됩니다' : '';
      if (statusEl) statusEl.textContent = translateText(`${dlLabel} 0%${bgHint}`, this.lang);
      try {
        const res = await installNativeAndroidUpdate(info.apkUrl, info.latestVersion, (pct) => {
          const clamped = Math.max(0, Math.min(100, Math.round(pct)));
          if (fillEl) fillEl.style.width = `${clamped}%`;
          if (statusEl) statusEl.textContent = translateText(`${dlLabel} ${clamped}%${bgHint}`, this.lang);
        });
        downloadingNow = false;
        if (fillEl) fillEl.style.width = '100%';
        if (isDesktopNativeApp()) {
          if (statusEl) statusEl.textContent = translateText('업데이트 설치 후 앱이 자동으로 다시 시작됩니다…', this.lang);
          window.setTimeout(close, 800);
        } else if (res.launched) {
          if (statusEl) statusEl.textContent = translateText('설치 화면을 여는 중…', this.lang);
          window.setTimeout(close, 800);
        } else {
          if (statusEl) statusEl.textContent = translateText('다운로드 완료 · 바로 설치할 수 있습니다.', this.lang);
          if (nowBtn) {
            nowBtn.disabled = false;
            nowBtn.textContent = translateText('지금 설치', this.lang);
          }
          if (laterBtn) {
            laterBtn.disabled = false;
            laterBtn.textContent = translateText('나중에', this.lang);
          }
        }
      } catch (err) {
        downloadingNow = false;
        if (nowBtn) {
          nowBtn.disabled = false;
          nowBtn.textContent = translateText('다시 시도', this.lang);
        }
        if (laterBtn) {
          laterBtn.disabled = false;
          laterBtn.textContent = translateText('나중에', this.lang);
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (statusEl) statusEl.textContent = translateText(`업데이트 실패: ${msg}`, this.lang);
        this.showToast(`업데이트 실패: ${msg}`);
      }
    });
  }

  private async initCloudAccount(justLoggedIn: boolean): Promise<void> {
    const [providers, user] = await Promise.all([fetchAuthProviders(), fetchCurrentUser()]);
    this.authProviders = providers;
    this.cloudUser = user;
    this.updateAccountButton();
    if (this.view === 'account') this.render();
    if (user) {
      if (justLoggedIn) {
        this.showToast(`${user.displayName}님 환영합니다 · 클라우드 동기화 중…`);
      }
      await this.runCloudSync(justLoggedIn);
      if (this.view === 'account') this.render();
    }
  }

  private async runCloudSync(notifyAlways = false): Promise<void> {
    if (!this.cloudUser || this.cloudSyncing) return;
    this.cloudSyncing = true;
    this.updateAccountButton();
    if (this.view === 'library') this.render();
    try {
      const rep = await syncWithCloud();
      this.cloudLastSyncAt = rep.syncedAt;
      if (rep.downloaded > 0 || rep.deletedLocal > 0 || rep.stateMerged) {
        if (rep.stateMerged) {
          this.lang = getSavedLang();
          this.langLocked = getLangLocked();
          applyShellI18n(this.lang, this.langLocked);
        }
        await this.refreshData();
        if (rep.stateMerged) this.autoSelectModel(true);
        if (this.view !== 'viewer') this.render();
      }
      if (notifyAlways || rep.downloaded > 0 || rep.uploaded > 0) {
        const parts: string[] = [];
        if (rep.downloaded > 0) parts.push(`받음 ${rep.downloaded}`);
        if (rep.uploaded > 0) parts.push(`올림 ${rep.uploaded}`);
        if (rep.deletedLocal > 0) parts.push(`정리 ${rep.deletedLocal}`);
        this.showToast(
          parts.length ? `클라우드 동기화 완료 · ${parts.join(' · ')}` : '클라우드와 최신 상태입니다.',
        );
      }
    } catch (err) {
      if (notifyAlways) {
        this.showToast(err instanceof Error ? err.message : String(err));
      }
      // If session expired, refresh user state
      const u = await fetchCurrentUser();
      if (!u) this.cloudUser = null;
    } finally {
      this.cloudSyncing = false;
      this.updateAccountButton();
      if (this.view === 'library' || this.view === 'account') this.render();
    }
  }

  private confirmDelete(title: string, message: string, confirmLabel = '삭제'): Promise<boolean> {
    return new Promise((resolve) => {
      document.getElementById('pr-confirm-modal')?.remove();
      const wrap = document.createElement('div');
      wrap.id = 'pr-confirm-modal';
      wrap.className = 'pr-confirm-backdrop';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      const trTitle = translateText(title, this.lang);
      const trMsg = translateText(message, this.lang);
      const trConfirm = translateText(confirmLabel, this.lang);
      const trCancel = translateText('취소', this.lang);
      wrap.innerHTML = `
        <div class="pr-confirm-dialog">
          <div class="pr-confirm-head">
            <span class="pr-confirm-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
            </span>
            <h3>${esc(trTitle)}</h3>
          </div>
          <p class="pr-confirm-msg">${esc(trMsg).replace(/\n/g, '<br/>')}</p>
          <div class="pr-confirm-acts">
            <button type="button" class="pr-btn pr-btn-sm" id="pr-confirm-cancel">${esc(trCancel)}</button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-confirm-ok">${esc(trConfirm)}</button>
          </div>
        </div>
      `;
      let settled = false;
      const done = (val: boolean) => {
        if (settled) return;
        settled = true;
        window.removeEventListener('keydown', onKey);
        wrap.remove();
        resolve(val);
      };
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          done(false);
        }
      };
      window.addEventListener('keydown', onKey);
      wrap.addEventListener('click', (ev) => {
        if (ev.target === wrap) done(false);
      });
      wrap.querySelector('#pr-confirm-cancel')?.addEventListener('click', () => done(false));
      wrap.querySelector('#pr-confirm-ok')?.addEventListener('click', () => done(true));
      document.body.appendChild(wrap);
      translateDomTree(wrap, this.lang);
      (wrap.querySelector('#pr-confirm-cancel') as HTMLButtonElement | null)?.focus();
    });
  }

  private updateAccountButton(): void {
    const btn = document.getElementById('pr-account-btn');
    if (!btn) return;
    btn.classList.toggle('active', this.view === 'account');
    const gearSvg = `
      <svg class="pr-acct-gear-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    `;
    const lbl = SHELL_NAV_LABELS[this.lang];
    if (this.cloudUser) {
      btn.classList.add('is-logged-in');
      btn.classList.toggle('is-syncing', this.cloudSyncing);
      btn.innerHTML = `
        ${gearSvg}
        <span class="pr-acct-lbl">${esc(lbl.account)}</span>
        <span class="pr-sync-dot${this.cloudSyncing ? ' is-spin' : ''}" aria-hidden="true"></span>
      `;
      btn.title = `${this.cloudUser.displayName} (${this.cloudUser.provider}) · ${lbl.accountTitle}`;
      btn.setAttribute('aria-label', lbl.accountAria);
    } else {
      btn.classList.remove('is-logged-in', 'is-syncing');
      btn.innerHTML = `
        ${gearSvg}
        <span class="pr-acct-lbl">${esc(lbl.account)}</span>
      `;
      btn.title = lbl.accountTitle;
      btn.setAttribute('aria-label', lbl.accountAria);
    }
  }

  private collectPlatformSeatSuggestions(): Array<{ name: string; platform: NicknamePlatform; count: number }> {
    const map = new Map<string, { name: string; platform: NicknamePlatform; count: number }>();
    for (const rec of this.allRecords) {
      const detected = detectPlatform(rec);
      const plat: NicknamePlatform = detected === 'local' ? 'all' : detected;
      for (const s of rec.payload?.seats || []) {
        const name = String(s?.nickname || '').trim();
        if (!name || name === 'AI' || name === 'NoName' || /^Player\s*\d+$/i.test(name)) continue;
        const already = this.userNicknameEntries.some(
          (e) => e.name.toLowerCase() === name.toLowerCase() && (e.platform === plat || e.platform === 'all'),
        );
        if (already) continue;
        const key = `${plat}::${name.toLowerCase()}`;
        const prev = map.get(key);
        if (prev) prev.count += 1;
        else map.set(key, { name, platform: plat, count: 1 });
      }
    }
    return Array.from(map.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 12);
  }

  private availableModelOptionsForMode(mode: '4p' | '3p'): Array<{ version: string; label: string; engine: string }> {
    const out: Array<{ version: string; label: string; engine: string }> = [];
    const seen = new Set<string>();
    const add = (version: string, label: string, engine: string) => {
      const k = version.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ version, label, engine });
    };
    for (const m of this.models) {
      if (m.mode !== mode) continue;
      if (m.engine === 'prism') {
        add(m.version, `${m.label} (Prism)`, 'prism');
      } else if (m.engine === 'pxr') {
        add(m.version, `${m.label} (PxR)`, 'pxr');
      } else {
        const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
        for (const b of bots) {
          add(miaiModelVersionFor(mode, b), `${MIAI_BOT_LABELS[b] || `Miai ${b}`}`, 'miai');
        }
      }
    }
    // Also include models already present in saved review records for this mode
    for (const r of this.allRecords) {
      if (r.mode !== mode || !r.model_version) continue;
      add(r.model_version, r.model_version, r.engine);
    }
    return out;
  }

  private renderAccountPage(): void {
    const apiBase = getSyncApiBase();
    const discordSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>`;
    const githubSvg = `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.02 1.76 2.69 1.25 3.35.95.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.16 1.18a10.96 10.96 0 0 1 5.76 0c2.19-1.49 3.16-1.18 3.16-1.18.62 1.58.23 2.75.11 3.04.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>`;

    const syncCardHtml = this.cloudUser
      ? (() => {
          const u = this.cloudUser!;
          const lastSyncStr = this.cloudLastSyncAt ? fmtDate(this.cloudLastSyncAt) : '동기화 기록 없음';
          const identities = u.identities?.length
            ? u.identities
            : [
                {
                  provider: u.provider,
                  providerUid: '',
                  username: u.username,
                  displayName: u.displayName,
                  avatarUrl: u.avatarUrl,
                  linkedAt: u.createdAt,
                },
              ];
          const discordId = identities.find((x) => x.provider === 'discord');
          const githubId = identities.find((x) => x.provider === 'github');
          const canUnlink = identities.length >= 2;
          const linkedRow = (
            prov: 'discord' | 'github',
            label: string,
            ico: string,
            entry: (typeof identities)[number] | undefined,
            enabled: boolean,
          ) => `
            <div class="pr-linked-row">
              <div class="pr-linked-left">
                <span class="pr-linked-ico is-${prov}">${ico}</span>
                <div>
                  <strong>${label}</strong>
                  <div class="pr-acct-sub">${entry ? `@${esc(entry.username)}` : '미연결'}</div>
                </div>
              </div>
              <div class="pr-linked-right">
                ${
                  entry
                    ? `<span class="pr-pill is-linked">연결됨</span>${
                        canUnlink
                          ? `<button type="button" class="pr-btn pr-btn-sm" data-unlink-provider="${prov}">해제</button>`
                          : ''
                      }`
                    : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-link-provider="${prov}" ${!enabled ? 'disabled' : ''}>연결하기</button>`
                }
              </div>
            </div>
          `;
          const shownAcctName = getUserDisplayName() || u.displayName;
          return `
            <section class="pr-card">
              <div class="pr-card-head">
                <h2>계정 · 클라우드 동기화</h2>
                <span class="pr-pill">${identities.length >= 2 ? 'Discord + GitHub' : esc(u.provider === 'discord' ? 'Discord' : 'GitHub')}</span>
              </div>
              <div class="pr-acct-profile">
                ${
                  u.avatarUrl
                    ? `<img class="pr-acct-avatar-lg" src="${esc(u.avatarUrl)}" alt="" width="48" height="48" referrerpolicy="no-referrer" />`
                    : `<span class="pr-acct-avatar-lg is-fallback">${esc((shownAcctName || u.username || '?').slice(0, 1).toUpperCase())}</span>`
                }
                <div class="pr-acct-profile-body">
                  ${
                    this.editingAccountName
                      ? `
                        <div class="pr-acct-inline-edit">
                          <input
                            type="text"
                            id="pr-acct-inline-name-input"
                            class="pr-input pr-input-xs"
                            maxlength="32"
                            value="${esc(getUserDisplayName() || u.displayName)}"
                            placeholder="표시할 닉네임 입력"
                          />
                          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-acct-inline-name-save">저장</button>
                          <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-inline-name-cancel">취소</button>
                        </div>
                      `
                      : `
                        <div class="pr-acct-name-row">
                          <div class="pr-acct-name">${esc(shownAcctName)}</div>
                          <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-inline-name-edit">닉네임 변경</button>
                        </div>
                      `
                  }
                  <div class="pr-acct-sub">@${esc(u.username)}</div>
                </div>
              </div>
              <div class="pr-acct-meta">
                <div><span>복기 기록</span><strong>${this.library.length}건</strong></div>
                <div><span>등록 닉네임</span><strong>${this.userNicknameEntries.length}개</strong></div>
                <div><span>최근 동기화</span><strong>${esc(lastSyncStr)}</strong></div>
              </div>
              <div class="pr-linked-box">
                <div class="pr-linked-title">연결된 로그인 방식 (어느 쪽으로 로그인해도 같은 계정)</div>
                ${linkedRow('discord', 'Discord', discordSvg, discordId, this.authProviders.discord)}
                ${linkedRow('github', 'GitHub', githubSvg, githubId, this.authProviders.github)}
              </div>
              <div class="pr-acct-actions">
                <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-sync-now" ${this.cloudSyncing ? 'disabled' : ''}>
                  ${this.cloudSyncing ? '동기화 중…' : '지금 동기화'}
                </button>
                <button type="button" class="pr-btn pr-btn-danger" id="pr-acct-logout">로그아웃</button>
                <button type="button" class="pr-btn" id="pr-acct-logout-all" title="이 계정에 로그인된 모든 PC·모바일·앱 세션을 즉시 종료합니다">모든 기기 로그아웃</button>
              </div>
            </section>
          `;
        })()
      : (() => {
          const anyEnabled = this.authProviders.discord || this.authProviders.github;
          const noApiMsg = !apiBase
            ? '<div class="pr-error" style="margin-top:0">동기화 서버 주소가 설정되지 않아 로컬 모드로만 동작 중입니다.</div>'
            : !anyEnabled
              ? '<div class="pr-guide-box" style="margin-top:0">서버에 Discord / GitHub OAuth 키를 등록하면 즉시 로그인할 수 있습니다.</div>'
              : '';
          return `
            <section class="pr-card">
              <div class="pr-card-head">
                <h2>계정 · 클라우드 동기화</h2>
                <span class="pr-pill">로컬 모드</span>
              </div>
              <p class="pr-acct-note" style="margin-top:0">
                로그인하면 <strong>복기 기록 · 북마크 · 플랫폼별 닉네임 · 메인 모델 설정</strong>이 PC 웹 · 모바일 웹 · 앱 간 자동으로 동기화됩니다.
              </p>
              ${noApiMsg}
              <div class="pr-oauth-stack">
                <button type="button" class="pr-oauth-btn is-discord" id="pr-login-discord" ${!apiBase || !this.authProviders.discord ? 'disabled' : ''}>
                  ${discordSvg}
                  <span>Discord로 계속하기</span>
                </button>
                <button type="button" class="pr-oauth-btn is-github" id="pr-login-github" ${!apiBase || !this.authProviders.github ? 'disabled' : ''}>
                  ${githubSvg}
                  <span>GitHub로 계속하기</span>
                </button>
              </div>
              <p class="pr-acct-sub" style="margin-top:10px">
                로그인하지 않아도 아래 닉네임과 메인 모델 설정은 브라우저 로컬에 저장되어 바로 적용됩니다.
              </p>
            </section>
          `;
        })();

    const opts4p = this.availableModelOptionsForMode('4p');
    const opts3p = this.availableModelOptionsForMode('3p');
    const buildOrderedPriorityModels = (mode: GameMode, opts: Array<{ version: string; label: string }>) => {
      const byLow = new Map<string, { version: string; label: string }>();
      for (const o of opts) {
        const low = o.version.toLowerCase();
        if (!byLow.has(low)) byLow.set(low, o);
      }
      for (const r of this.allRecords) {
        if (r.mode !== mode) continue;
        const low = r.model_version.toLowerCase();
        if (!byLow.has(low)) byLow.set(low, { version: r.model_version, label: r.model_version });
      }
      const saved = mode === '3p' ? this.libModelOrder3p : this.libModelOrder4p;
      const ordered: Array<{ version: string; label: string }> = [];
      const seen = new Set<string>();
      for (const mv of saved) {
        const low = mv.toLowerCase();
        const found = byLow.get(low);
        if (found && !seen.has(low)) {
          ordered.push(found);
          seen.add(low);
        }
      }
      for (const [low, o] of byLow) {
        if (!seen.has(low)) {
          ordered.push(o);
          seen.add(low);
        }
      }
      return ordered;
    };
    const prio4p = buildOrderedPriorityModels('4p', opts4p);
    const prio3p = buildOrderedPriorityModels('3p', opts3p);
    const renderPriorityList = (mode: GameMode, list: Array<{ version: string; label: string }>) => {
      if (list.length < 2) return '';
      const hasCustom = (mode === '3p' ? this.libModelOrder3p : this.libModelOrder4p).length > 0;
      return `
        <div class="pr-order-block">
          <div class="pr-order-head">
            <span class="pr-pill is-${mode}">${mode.toUpperCase()}</span>
            <strong>${mode === '3p' ? '3인' : '4인'} 복기 기록 모델 우선순위</strong>
            ${hasCustom ? `<button type="button" class="pr-btn pr-btn-xs" data-order-reset="${mode}">초기화</button>` : ''}
          </div>
          <div class="pr-order-list">
            ${list
              .map(
                (item, idx) => `
              <div class="pr-order-row">
                <span class="pr-order-rank">${idx + 1}</span>
                <span class="pr-order-name">${esc(item.label)}</span>
                <div class="pr-order-acts">
                  <button type="button" class="pr-btn pr-btn-xs" data-order-move="${mode}:${idx}:-1" ${idx === 0 ? 'disabled' : ''} aria-label="위로">↑</button>
                  <button type="button" class="pr-btn pr-btn-xs" data-order-move="${mode}:${idx}:1" ${idx === list.length - 1 ? 'disabled' : ''} aria-label="아래로">↓</button>
                </div>
              </div>
            `,
              )
              .join('')}
          </div>
        </div>
      `;
    };
    const primaryModelsCardHtml = `
      <section class="pr-card">
        <div class="pr-card-head">
          <h2>메인 복기 모델 · 표시 우선순위</h2>
          <span class="pr-muted" style="font-size:0.82rem">4인 · 3인 기본 모델 및 복기 기록 정렬 순서</span>
        </div>
        <p class="pr-acct-note" style="margin-top:0">
          여러 모델을 함께 복기한 경우 여기서 정한 우선순위대로 복기 기록 왼쪽부터 표시되며 1순위 모델이 기본으로 열립니다.
        </p>
        <div class="pr-primary-model-grid">
          <div class="pr-primary-model-box">
            <label for="pr-primary-model-4p">
              <span class="pr-pill is-4p">4P</span>
              <strong>4인마작 메인 모델</strong>
            </label>
            <select id="pr-primary-model-4p" class="pr-select">
              <option value="" ${!this.primaryModel4p ? 'selected' : ''}>자동 (플랫폼·티어 기반 기본값)</option>
              ${opts4p
                .map(
                  (o) =>
                    `<option value="${esc(o.version)}" ${this.primaryModel4p.toLowerCase() === o.version.toLowerCase() ? 'selected' : ''}>${esc(o.label)}</option>`,
                )
                .join('')}
            </select>
          </div>
          <div class="pr-primary-model-box">
            <label for="pr-primary-model-3p">
              <span class="pr-pill is-3p">3P</span>
              <strong>3인마작 메인 모델</strong>
            </label>
            <select id="pr-primary-model-3p" class="pr-select">
              <option value="" ${!this.primaryModel3p ? 'selected' : ''}>자동 (기본값)</option>
              ${opts3p
                .map(
                  (o) =>
                    `<option value="${esc(o.version)}" ${this.primaryModel3p.toLowerCase() === o.version.toLowerCase() ? 'selected' : ''}>${esc(o.label)}</option>`,
                )
                .join('')}
            </select>
          </div>
        </div>
        ${prio4p.length >= 2 || prio3p.length >= 2 ? `<div class="pr-order-grid">${renderPriorityList('4p', prio4p)}${renderPriorityList('3p', prio3p)}</div>` : ''}
        ${
          opts4p.length === 0 || opts3p.length === 0
            ? `<div style="margin-top:10px"><button type="button" class="pr-btn pr-btn-sm" id="pr-acct-goto-models">로컬 모델 추가 다운로드</button></div>`
            : ''
        }
      </section>
    `;

    const suggestions = this.collectPlatformSeatSuggestions();
    const platCardsHtml = NICKNAME_PLATFORMS.map((plat) => {
      const list = this.userNicknameEntries.filter((e) => e.platform === plat);
      const isSelected = this.accountNickPlatform === plat;
      return `
        <div class="pr-plat-nick-card ${isSelected ? 'is-selected' : ''}" data-select-nick-plat="${plat}">
          <div class="pr-plat-nick-head">
            <div style="display:flex;align-items:center;gap:6px">
              <strong>${esc(NICKNAME_PLATFORM_LABELS[plat])}</strong>
              <span class="pr-nav-pill">${list.length}</span>
            </div>
            <button type="button" class="pr-btn pr-btn-sm" data-pick-nick-plat="${plat}">${isSelected ? '선택됨' : '여기에 추가'}</button>
          </div>
          <div class="pr-plat-nick-chips">
            ${
              list.length > 0
                ? list
                    .map(
                      (e) => `
                  <span class="pr-nick-chip">
                    <span>${esc(e.name)}</span>
                    <button type="button" data-acct-del-nick="${esc(e.name)}" data-acct-del-plat="${plat}" aria-label="${esc(e.name)} 삭제">×</button>
                  </span>
                `,
                    )
                    .join('')
                : `<span class="pr-muted" style="font-size:0.82rem">등록된 닉네임 없음</span>`
            }
          </div>
        </div>
      `;
    }).join('');

    const suggestHtml = suggestions.length
      ? `
        <div class="pr-acct-suggest">
          <span class="pr-muted" style="font-size:0.82rem;font-weight:600">복기 기록에서 감지된 닉네임 (클릭하여 해당 플랫폼에 바로 등록)</span>
          <div class="pr-nick-chips" style="margin-top:6px">
            ${suggestions
              .map(
                (s) => `
              <button type="button" class="pr-nick-suggest-btn" data-acct-quick-nick="${esc(s.name)}" data-acct-quick-plat="${s.platform}">
                <span class="pr-nick-plat-tag">${esc(NICKNAME_PLATFORM_LABELS[s.platform])}</span>
                <span>+ ${esc(s.name)}</span>
              </button>
            `,
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    const customDisplayName = getUserDisplayName();
    const effectiveDisplayName = resolveEffectivePlayerName(this.cloudUser?.displayName);
    const defaultMiaiPanelOn = !isAndroidNativeApp();
    const miaiDefPref = (() => {
      try {
        const v = localStorage.getItem('pr_miai_def');
        if (v === '1') return true;
        if (v === '0') return false;
      } catch {
        // ignore
      }
      return defaultMiaiPanelOn;
    })();
    const miaiAtkPref = (() => {
      try {
        const v = localStorage.getItem('pr_miai_atk');
        if (v === '1') return true;
        if (v === '0') return false;
      } catch {
        // ignore
      }
      return defaultMiaiPanelOn;
    })();
    const miaiPopModePref = (() => {
      try {
        return localStorage.getItem('pr_miai_pop_mode') !== '0';
      } catch {
        return true;
      }
    })();
    const rvDealInPref = (() => {
      try { return localStorage.getItem('pr_rv_dealin') !== '0'; } catch { return true; }
    })();
    const rvDangerPtsPref = (() => {
      try { return localStorage.getItem('pr_rv_danger_pts') !== '0'; } catch { return true; }
    })();
    const rvTenpaiPref = (() => {
      try { return localStorage.getItem('pr_rv_tenpai') !== '0'; } catch { return true; }
    })();
    const rvEvPref = (() => {
      try { return localStorage.getItem('pr_rv_ev') !== '0'; } catch { return true; }
    })();
    const rvVerdictPref = (() => {
      try { return localStorage.getItem('pr_rv_verdict') !== '0'; } catch { return true; }
    })();
    const rvUiModePref = (() => {
      try {
        const v = localStorage.getItem('pr_rv_ui_mode');
        if (v === 'minimal' || v === 'compact' || v === 'detail') return v;
      } catch {
        // ignore
      }
      const isMobDef =
        isAndroidNativeApp() ||
        (typeof window !== 'undefined' &&
          (window.innerWidth <= 760 || Boolean(window.matchMedia?.('(pointer: coarse)').matches)));
      return isMobDef ? 'minimal' : 'detail';
    })();
    const nicknamesCardHtml = `
      <section class="pr-card">
        <div class="pr-card-head">
          <h2>프로필 · 플랫폼별 내 닉네임 설정</h2>
          <span class="pr-pill">${this.userNicknameEntries.length}개 등록</span>
        </div>
        <div class="pr-display-name-box">
          <div class="pr-display-name-head">
            <strong>표시 계정명</strong>
            <span class="pr-muted">AI 대국 자리명 및 상단 프로필에 표시됩니다. 비워두면 등록된 첫 번째 닉네임(현재: <b>${esc(effectiveDisplayName)}</b>)이 사용됩니다.</span>
          </div>
          <div class="pr-acct-nick-form" style="margin-top:6px">
            <input
              type="text"
              id="pr-acct-display-name"
              class="pr-input"
              maxlength="32"
              value="${esc(customDisplayName)}"
              placeholder="표시할 계정명 입력 (예: ${esc(this.userNicknames[0] || this.cloudUser?.displayName || '치즈나베')})"
            />
            <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-display-save">저장</button>
            ${
              customDisplayName
                ? '<button type="button" class="pr-btn" id="pr-acct-display-reset">자동 사용</button>'
                : ''
            }
          </div>
        </div>
        <label class="pr-play-assist-row" style="margin-bottom:8px">
          <div>
            <strong>내 닉네임 대국만 통계에 포함</strong>
            <span class="pr-muted">기본 활성화 · 복기 기록 · 내 데이터 · 악수 모음 통계에 내 닉네임 좌석만 집계합니다.</span>
          </div>
          <input type="checkbox" id="pr-acct-only-mine" ${this.statsOnlyMine ? 'checked' : ''} />
        </label>
        <div class="pr-display-name-box" style="margin-bottom:12px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px">
            <div class="pr-display-name-head">
              <strong>패보 복기 화면 · 지표 표시 설정</strong>
              <span class="pr-muted">복기 화면에서 보일 보조 지표를 개별적으로 켜거나 끌 수 있습니다. (복기 화면 우측 상단 「표시」 버튼에서도 즉시 전환 가능)</span>
            </div>
            <div style="display:inline-flex;gap:6px;flex-shrink:0">
              <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-rv-all-on">싹 다 켜기</button>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-acct-rv-all-off">싹 다 끄기 (추천율만)</button>
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px">
            <div class="pr-play-assist-row" style="cursor:default">
              <div>
                <strong>복기 화면 기본 UI</strong>
                <span class="pr-muted">모바일 기본은 단순 UI, PC 기본은 상세 UI입니다. 복기 중 전환 버튼은 현재 복기에만 적용되며 기본값은 여기서 바꿀 수 있습니다.</span>
              </div>
              <div class="seg" role="group" aria-label="복기 화면 기본 UI">
                <button type="button" class="seg-btn${rvUiModePref === 'minimal' ? ' active' : ''}" data-acct-rv-uimode="minimal">단순 UI</button>
                <button type="button" class="seg-btn${rvUiModePref === 'compact' ? ' active' : ''}" data-acct-rv-uimode="compact">컴팩트</button>
                <button type="button" class="seg-btn${rvUiModePref === 'detail' ? ' active' : ''}" data-acct-rv-uimode="detail">상세 UI</button>
              </div>
            </div>
            <label class="pr-play-assist-row">
              <div>
                <strong>판정 · 악수 배지 · 추천율 차 표시</strong>
                <span class="pr-muted">AI와 불일치, ?악수, 2/4 악수, 추천율 차·순위 배지를 표시합니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-rv-verdict" ${rvVerdictPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>방총률 표시</strong>
                <span class="pr-muted">손패 하단 방총률 게이지 및 후보표 방총률 수치를 표시합니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-rv-dealin" ${rvDealInPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>기대타점 (방총 시 예상 실점) 표시</strong>
                <span class="pr-muted">손패 호버 예상 실점 툴팁 및 후보표 예상 타점을 표시합니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-rv-danger-pts" ${rvDangerPtsPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>텐파이율 표시</strong>
                <span class="pr-muted">보드 타가 이름표 옆 텐파이 확률 배지와 사이드바 텐파이 확률 줄을 표시합니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-rv-tenpai" ${rvTenpaiPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>기댓값 (E[V] · 손실) 표시</strong>
                <span class="pr-muted">국면 기댓값(E[V])과 후보별 EV·pt 손실 수치를 표시합니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-rv-ev" ${rvEvPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>Miai 수비 패널 기본 표시</strong>
                <span class="pr-muted">복기 화면 좌측에 방총 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)</span>
              </div>
              <input type="checkbox" id="pr-acct-miai-def" ${miaiDefPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>Miai 공격 패널 기본 표시</strong>
                <span class="pr-muted">복기 화면 우측에 화료 타점 분포 패널을 상시 표시합니다. (앱 기본 OFF)</span>
              </div>
              <input type="checkbox" id="pr-acct-miai-atk" ${miaiAtkPref ? 'checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>수비·공격 버튼 클릭 시 반투명 팝업으로 열기</strong>
                <span class="pr-muted">켜면 보드 위 반투명 팝업으로 띄우고, 끄면 좌우 고정 패널을 바로 켜고 끕니다.</span>
              </div>
              <input type="checkbox" id="pr-acct-miai-pop-mode" ${miaiPopModePref ? 'checked' : ''} />
            </label>
          </div>
        </div>
        <p class="pr-acct-note" style="margin-top:0">
          플랫폼마다 본계정·부계정을 여러 개 등록해 두면 패보를 불러올 때 내 시점이 자동 선택되고, 통계·악수 모음·퀴즈에서 내 대국만 정확히 집계됩니다.
        </p>
        <div class="pr-plat-picker-row" role="group" aria-label="닉네임 플랫폼 선택">
          ${NICKNAME_PLATFORMS.map(
            (plat) => `
            <button type="button" class="pr-chip-btn ${this.accountNickPlatform === plat ? 'is-active' : ''}" data-pick-nick-plat="${plat}">
              ${esc(NICKNAME_PLATFORM_LABELS[plat])}
              <span>${this.userNicknameEntries.filter((e) => e.platform === plat).length}</span>
            </button>
          `,
          ).join('')}
        </div>
        <div class="pr-acct-nick-form">
          <input
            type="text"
            id="pr-acct-nick-input"
            class="pr-input"
            placeholder="${esc(NICKNAME_PLATFORM_LABELS[this.accountNickPlatform])} 닉네임 입력 (쉼표로 여러 부계 동시 등록 가능)"
          />
          <button type="button" class="pr-btn pr-btn-primary" id="pr-acct-nick-add">추가</button>
        </div>
        ${suggestHtml}
        <div class="pr-plat-nick-grid">
          ${platCardsHtml}
        </div>
      </section>
    `;

    const bgUpdState = isAndroidNativeApp()
      ? getNativeUpdateDownloadState() || this.nativeUpdateDownloadState
      : null;
    const androidUpdStatus =
      bgUpdState?.state === 'downloading'
        ? `v${esc(bgUpdState.version)} 다운로드 중… ${bgUpdState.progress}% (백그라운드 진행 중)`
        : bgUpdState?.state === 'ready' && bgUpdState.ready
          ? `v${esc(bgUpdState.version)} 다운로드 완료 · 설치 준비됨`
          : this.availableAndroidUpdate?.hasUpdate
            ? `새 버전(v${esc(this.availableAndroidUpdate.latestVersion)})이 있습니다.`
            : '최신 버전입니다.';
    const androidUpdBtnLabel =
      bgUpdState?.state === 'downloading'
        ? '진행 보기'
        : bgUpdState?.state === 'ready' && bgUpdState.ready
          ? '지금 설치'
          : '업데이트 확인';
    const androidCardHtml = isNativeApp()
      ? `
        <section class="pr-card">
          <div class="pr-card-head">
            <h2>앱 업데이트</h2>
            <span class="pr-pill">v${esc(getAndroidAppInfo()?.versionName || '1.0.0')}</span>
          </div>
          <div class="pr-native-upd-box" style="margin-top:0">
            <span class="pr-muted" id="pr-native-upd-status">${androidUpdStatus}</span>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-native-check-upd">${androidUpdBtnLabel}</button>
          </div>
        </section>
      `
      : '';

    const miniGhHtml = `
      <a
        href="https://github.com/Hot6Mania/paipu-review"
        target="_blank"
        rel="noopener noreferrer"
        class="pr-mini-gh"
        title="GitHub"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.77.11 3.06.74.81 1.19 1.84 1.19 3.1 0 4.43-2.69 5.41-5.26 5.69.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/>
        </svg>
        <span>GitHub</span>
      </a>
    `;

    const languageCardHtml = `
      <section class="pr-card">
        <div class="pr-card-head">
          <h2>언어 설정</h2>
          <span class="pr-pill" data-no-i18n="1">${esc(LANG_NATIVE_LABELS[this.lang])}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <div class="pr-play-assist-row" style="cursor:default">
            <div>
              <strong>표시 언어</strong>
              <span class="pr-muted">사이트와 복기 화면의 표시 언어를 선택합니다.</span>
            </div>
            <div class="seg" role="group" aria-label="Language" data-no-i18n="1">
              ${SUPPORTED_LANGS.map(
                (code) =>
                  `<button type="button" class="seg-btn${this.lang === code ? ' active' : ''}" data-acct-lang="${code}">${esc(LANG_NATIVE_LABELS[code])}</button>`,
              ).join('')}
            </div>
          </div>
          <label class="pr-play-assist-row">
            <div>
              <strong>언어 고정 (상단바 언어 선택 숨기기)</strong>
              <span class="pr-muted">켜면 상단바의 언어 선택 버튼을 숨겨 화면을 더 깔끔하게 표시합니다. 언어는 언제든 이 설정에서 변경할 수 있습니다.</span>
            </div>
            <input type="checkbox" id="pr-acct-lang-lock" ${this.langLocked ? 'checked' : ''} />
          </label>
        </div>
      </section>
    `;

    this.root.innerHTML = `
      <div class="pr-acct-page">
        <div class="pr-acct-top-grid">
          ${syncCardHtml}
          ${primaryModelsCardHtml}
        </div>
        ${languageCardHtml}
        ${nicknamesCardHtml}
        ${androidCardHtml}
        <div class="pr-acct-gh-row">${miniGhHtml}</div>
      </div>
    `;

    document.querySelectorAll<HTMLButtonElement>('[data-acct-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = normalizeLang(btn.dataset.acctLang);
        if (next === this.lang) return;
        this.setAppLanguage(next);
      });
    });
    const langLockEl = document.getElementById('pr-acct-lang-lock') as HTMLInputElement | null;
    langLockEl?.addEventListener('change', () => {
      this.setLanguageLocked(Boolean(langLockEl.checked));
    });

    document.getElementById('pr-login-discord')?.addEventListener('click', () => {
      try {
        if (isNativeApp()) {
          openNativeOAuthUrl(buildSocialLoginUrl('discord', 'paipureview://auth'));
        } else {
          window.location.href = buildSocialLoginUrl('discord');
        }
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : String(err));
      }
    });
    document.getElementById('pr-login-github')?.addEventListener('click', () => {
      try {
        if (isNativeApp()) {
          openNativeOAuthUrl(buildSocialLoginUrl('github', 'paipureview://auth'));
        } else {
          window.location.href = buildSocialLoginUrl('github');
        }
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : String(err));
      }
    });
    document.getElementById('pr-acct-inline-name-edit')?.addEventListener('click', () => {
      this.editingAccountName = true;
      this.render();
      const inp = document.getElementById('pr-acct-inline-name-input') as HTMLInputElement | null;
      inp?.focus();
      inp?.select();
    });
    const saveInlineAccountName = () => {
      const inp = document.getElementById('pr-acct-inline-name-input') as HTMLInputElement | null;
      const saved = setUserDisplayName(inp?.value || '');
      this.editingAccountName = false;
      this.updateAccountButton();
      this.showToast(
        saved ? `닉네임이 "${saved}"(으)로 변경되었습니다.` : '닉네임을 기본값으로 되돌렸습니다.',
      );
      this.render();
    };
    document.getElementById('pr-acct-inline-name-save')?.addEventListener('click', saveInlineAccountName);
    document.getElementById('pr-acct-inline-name-cancel')?.addEventListener('click', () => {
      this.editingAccountName = false;
      this.render();
    });
    document.getElementById('pr-acct-inline-name-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveInlineAccountName();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.editingAccountName = false;
        this.render();
      }
    });

    document.getElementById('pr-acct-sync-now')?.addEventListener('click', () => {
      void this.runCloudSync(true);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-link-provider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const prov = btn.dataset.linkProvider as 'discord' | 'github';
        if (!prov) return;
        try {
          btn.disabled = true;
          const url = await requestLinkProviderUrl(
            prov,
            isNativeApp() ? 'paipureview://auth' : undefined,
          );
          if (isNativeApp()) {
            openNativeOAuthUrl(url);
          } else {
            window.location.href = url;
          }
        } catch (err) {
          btn.disabled = false;
          this.showToast(err instanceof Error ? err.message : String(err));
        }
      });
    });
    document.querySelectorAll<HTMLButtonElement>('[data-unlink-provider]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const prov = btn.dataset.unlinkProvider as 'discord' | 'github';
        if (!prov) return;
        try {
          btn.disabled = true;
          this.cloudUser = await unlinkProvider(prov);
          this.updateAccountButton();
          this.showToast(`${prov === 'discord' ? 'Discord' : 'GitHub'} 연결이 해제되었습니다.`);
          this.render();
        } catch (err) {
          btn.disabled = false;
          this.showToast(err instanceof Error ? err.message : String(err));
        }
      });
    });
    document.getElementById('pr-acct-logout')?.addEventListener('click', async () => {
      await logoutCloudAccount();
      this.cloudUser = null;
      this.updateAccountButton();
      this.showToast('로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.');
      this.render();
    });
    document.getElementById('pr-acct-logout-all')?.addEventListener('click', async () => {
      try {
        await logoutAllCloudDevices();
      } catch {
        // token already cleared locally
      }
      this.cloudUser = null;
      this.updateAccountButton();
      this.showToast('모든 기기에서 로그아웃되었습니다. 로컬 데이터는 그대로 유지됩니다.');
      this.render();
    });
    document.getElementById('pr-acct-goto-models')?.addEventListener('click', () => this.switchView('models'));

    const sel4p = document.getElementById('pr-primary-model-4p') as HTMLSelectElement | null;
    sel4p?.addEventListener('change', () => {
      this.primaryModel4p = setPrimaryReviewModel('4p', sel4p.value);
      this.showToast(
        this.primaryModel4p ? `4인마작 메인 모델: ${this.primaryModel4p}` : '4인마작 메인 모델: 자동',
      );
      this.render();
    });
    const sel3p = document.getElementById('pr-primary-model-3p') as HTMLSelectElement | null;
    sel3p?.addEventListener('change', () => {
      this.primaryModel3p = setPrimaryReviewModel('3p', sel3p.value);
      this.showToast(
        this.primaryModel3p ? `3인마작 메인 모델: ${this.primaryModel3p}` : '3인마작 메인 모델: 자동',
      );
      this.render();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-order-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const raw = btn.dataset.orderMove || '';
        const [modeRaw, idxStr, dirStr] = raw.split(':');
        const mode: GameMode = modeRaw === '3p' ? '3p' : '4p';
        const idx = Number(idxStr);
        const dir = Number(dirStr);
        const curList = (mode === '3p' ? prio3p : prio4p).map((x) => x.version);
        const target = idx + dir;
        if (idx < 0 || target < 0 || idx >= curList.length || target >= curList.length) return;
        const next = [...curList];
        const [moved] = next.splice(idx, 1);
        next.splice(target, 0, moved);
        const saved = setLibraryModelOrder(mode, next);
        if (mode === '3p') this.libModelOrder3p = saved;
        else this.libModelOrder4p = saved;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-order-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode: GameMode = btn.dataset.orderReset === '3p' ? '3p' : '4p';
        setLibraryModelOrder(mode, []);
        if (mode === '3p') this.libModelOrder3p = [];
        else this.libModelOrder4p = [];
        this.showToast(`${mode === '3p' ? '3인' : '4인'} 모델 표시 우선순위를 초기화했습니다.`);
        this.render();
      });
    });

    const saveDisplayName = () => {
      const inp = document.getElementById('pr-acct-display-name') as HTMLInputElement | null;
      const saved = setUserDisplayName(inp?.value || '');
      this.updateAccountButton();
      this.showToast(
        saved ? `표시 계정명이 "${saved}"(으)로 저장되었습니다.` : '표시 계정명을 자동(등록 닉네임 우선)으로 설정했습니다.',
      );
      this.render();
    };
    document.getElementById('pr-acct-display-save')?.addEventListener('click', saveDisplayName);
    document.getElementById('pr-acct-display-name')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveDisplayName();
      }
    });
    document.getElementById('pr-acct-display-reset')?.addEventListener('click', () => {
      setUserDisplayName('');
      this.updateAccountButton();
      this.showToast('표시 계정명을 자동(등록 닉네임 우선)으로 되돌렸습니다.');
      this.render();
    });

    document.getElementById('pr-acct-only-mine')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      this.setGlobalStatsOnlyMine(checked);
      this.showToast(checked ? '내 닉네임 대국만 통계에 포함합니다.' : '모든 좌석 대국을 통계에 포함합니다.');
      this.render();
    });

    const setAllRvDisplayPrefs = (on: boolean) => {
      const v = on ? '1' : '0';
      try {
        localStorage.setItem('pr_rv_dealin', v);
        localStorage.setItem('pr_rv_danger_pts', v);
        localStorage.setItem('pr_rv_tenpai', v);
        localStorage.setItem('pr_rv_ev', v);
        localStorage.setItem('pr_rv_verdict', v);
        localStorage.setItem('pr_miai_def', v);
        localStorage.setItem('pr_miai_atk', v);
      } catch {
        // ignore
      }
      this.showToast(on ? '복기 보조 지표를 모두 켰습니다.' : '복기 보조 지표를 모두 껐습니다. (추천율만 표시)');
      this.render();
    };
    document.getElementById('pr-acct-rv-all-on')?.addEventListener('click', () => setAllRvDisplayPrefs(true));
    document.getElementById('pr-acct-rv-all-off')?.addEventListener('click', () => setAllRvDisplayPrefs(false));

    document.querySelectorAll<HTMLButtonElement>('[data-acct-rv-uimode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.acctRvUimode;
        if (mode !== 'detail' && mode !== 'compact' && mode !== 'minimal') return;
        try { localStorage.setItem('pr_rv_ui_mode', mode); } catch { /* ignore */ }
        const lbl = mode === 'minimal' ? '단순 UI' : mode === 'compact' ? '컴팩트' : '상세 UI';
        this.showToast(`복기 화면 기본 레이아웃을 ${lbl}로 설정했습니다.`);
        this.render();
      });
    });

    document.getElementById('pr-acct-rv-verdict')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_rv_verdict', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '판정·악수 배지·추천율 차 표시를 켰습니다.' : '판정·악수 배지·추천율 차 표시를 껐습니다.');
    });

    document.getElementById('pr-acct-rv-dealin')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_rv_dealin', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '방총률 표시를 켰습니다.' : '방총률 표시를 껐습니다.');
    });

    document.getElementById('pr-acct-rv-danger-pts')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_rv_danger_pts', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '기대타점(예상 실점) 표시를 켰습니다.' : '기대타점(예상 실점) 표시를 껐습니다.');
    });

    document.getElementById('pr-acct-rv-tenpai')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_rv_tenpai', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '텐파이율 표시를 켰습니다.' : '텐파이율 표시를 껐습니다.');
    });

    document.getElementById('pr-acct-rv-ev')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_rv_ev', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '기댓값(E[V]·손실) 표시를 켰습니다.' : '기댓값(E[V]·손실) 표시를 껐습니다.');
    });

    document.getElementById('pr-acct-miai-def')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_miai_def', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? 'Miai 수비 패널을 기본 표시합니다.' : 'Miai 수비 패널을 기본 숨김으로 설정했습니다.');
    });

    document.getElementById('pr-acct-miai-atk')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_miai_atk', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? 'Miai 공격 패널을 기본 표시합니다.' : 'Miai 공격 패널을 기본 숨김으로 설정했습니다.');
    });

    document.getElementById('pr-acct-miai-pop-mode')?.addEventListener('change', (ev) => {
      const checked = (ev.currentTarget as HTMLInputElement).checked;
      try { localStorage.setItem('pr_miai_pop_mode', checked ? '1' : '0'); } catch { /* ignore */ }
      this.showToast(checked ? '수비·공격 버튼을 반투명 팝업 모드로 설정했습니다.' : '수비·공격 버튼을 고정 패널 전환 모드로 설정했습니다.');
    });

    document.querySelectorAll<HTMLButtonElement>('[data-pick-nick-plat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const plat = btn.dataset.pickNickPlat as NicknamePlatform;
        if (!plat) return;
        this.accountNickPlatform = plat;
        this.render();
        const inp = document.getElementById('pr-acct-nick-input') as HTMLInputElement | null;
        inp?.focus();
      });
    });

    const addAcctNick = () => {
      const inp = document.getElementById('pr-acct-nick-input') as HTMLInputElement | null;
      const raw = (inp?.value || '').trim();
      if (!raw) return;
      const parts = raw
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!parts.length) return;
      const hadNone = this.userNicknameEntries.length === 0;
      this.userNicknameEntries = addUserNicknameEntries(parts, this.accountNickPlatform);
      this.userNicknames = getUserNicknames();
      if (hadNone) this.setGlobalStatsOnlyMine(true);
      this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
      this.updateNavBadges();
      this.showToast(
        `${NICKNAME_PLATFORM_LABELS[this.accountNickPlatform]}에 ${parts.join(', ')} 등록됨`,
      );
      this.render();
    };
    document.getElementById('pr-acct-nick-add')?.addEventListener('click', addAcctNick);
    document.getElementById('pr-acct-nick-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addAcctNick();
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-acct-quick-nick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.acctQuickNick || '';
        const plat = normalizeNicknamePlatform(btn.dataset.acctQuickPlat);
        if (!name) return;
        const hadNone = this.userNicknameEntries.length === 0;
        this.userNicknameEntries = addUserNicknameEntries([name], plat);
        this.userNicknames = getUserNicknames();
        if (hadNone) this.setGlobalStatsOnlyMine(true);
        this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
        this.updateNavBadges();
        this.showToast(`${NICKNAME_PLATFORM_LABELS[plat]}에 "${name}" 등록됨`);
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-acct-del-nick]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const name = btn.dataset.acctDelNick || '';
        const plat = normalizeNicknamePlatform(btn.dataset.acctDelPlat);
        if (!name) return;
        this.userNicknameEntries = removeUserNicknameEntry(name, plat);
        this.userNicknames = getUserNicknames();
        this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
        this.updateNavBadges();
        this.render();
      });
    });

    document.getElementById('pr-native-check-upd')?.addEventListener('click', async () => {
      const liveState = isAndroidNativeApp() ? getNativeUpdateDownloadState() : null;
      if (liveState?.state === 'ready' && liveState.ready) {
        if (launchPendingNativeUpdateInstall()) {
          return;
        }
      }
      if (liveState?.state === 'downloading' && this.availableAndroidUpdate?.hasUpdate) {
        this.showAndroidUpdatePrompt(this.availableAndroidUpdate);
        return;
      }
      try {
        this.showToast('최신 버전 확인 중…');
        const info = await checkNativeAndroidUpdate();
        this.availableAndroidUpdate = info;
        if (this.view === 'account') this.render();
        if (!info.hasUpdate || !info.apkUrl) {
          this.showToast(`최신 버전(v${info.currentVersion})을 사용 중입니다.`);
          return;
        }
        this.showAndroidUpdatePrompt(info);
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : String(err));
      }
    });
  }

  private async tryOpenReviewFromUrl(skipHistory = false): Promise<boolean> {
    try {
      const params = new URLSearchParams(window.location.search);
      const revParam = (params.get('review') || '').trim();
      if (!revParam) return false;
      const modelParam = (params.get('model') || '').trim().toLowerCase();
      const seatParam = params.get('seat');
      const roundParam = params.get('round');
      const stepParam = params.get('step');

      const candidates = this.allRecords.filter(
        (r) => r.paipu_id === revParam || r.id === revParam,
      );
      if (candidates.length === 0) {
        this.showToast('이 브라우저 로컬 저장소에 해당 복기 기록이 없습니다.');
        clearViewerUrlParams();
        return false;
      }
      const prefModel = getPrimaryReviewModel(candidates[0].mode).toLowerCase();
      const chosen =
        (modelParam
          ? candidates.find((r) => r.model_version.toLowerCase() === modelParam)
          : undefined) ||
        (prefModel
          ? candidates.find((r) => r.model_version.toLowerCase() === prefModel)
          : undefined) ||
        candidates[0];
      const seat =
        seatParam !== null && /^\d+$/.test(seatParam)
          ? Number(seatParam)
          : (chosen.focus_seat ?? 0);
      const roundIdx =
        roundParam !== null && /^\d+$/.test(roundParam) ? Number(roundParam) : undefined;
      const stepIdx =
        stepParam !== null && /^\d+$/.test(stepParam) ? Number(stepParam) : undefined;

      await this.openReviewInViewer(chosen.payload, seat, { roundIdx, stepIdx }, { skipHistory });
      return true;
    } catch {
      return false;
    }
  }

  private async handlePopState(): Promise<void> {
    const opened = await this.tryOpenReviewFromUrl(true);
    if (opened) return;
    const target = viewFromLocation(window.location.pathname, window.location.hash);
    this.switchView(target, { skipHistory: true });
  }

  private showToast = (msg: string): void => {
    this.toastEl.textContent = translateText(msg, this.lang);
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
      this.toastTimer = null;
    }, 3200);
  };

  private setAppLanguage(nextLang: AppLang): void {
    const norm = normalizeLang(nextLang);
    if (norm === this.lang) return;
    this.lang = norm;
    setSavedLang(norm);
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
    applyShellI18n(this.lang, this.langLocked);
    document.title = translateText(titleForView(this.view), this.lang);
    this.updateAccountButton();
    this.updateBgReviewBanner();
    if (this.view === 'viewer' && this.activeViewerArgs) {
      const { review, focusSeat, roundIdx, stepIdx } = this.activeViewerArgs;
      void this.openReviewInViewer(review, focusSeat, { roundIdx, stepIdx });
    } else if (this.view === 'quiz') {
      void this.renderQuiz();
    } else if (this.view === 'play') {
      this.livePlay?.render();
    } else {
      this.render();
    }
  }

  private setLanguageLocked(locked: boolean): void {
    this.langLocked = locked;
    setLangLocked(locked);
    applyShellI18n(this.lang, this.langLocked);
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
    this.showToast(
      locked
        ? '언어를 고정하고 상단바 언어 선택을 숨겼습니다.'
        : '상단바 언어 선택을 다시 표시합니다.',
    );
  }

  private bindTopbar(): void {
    document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.nav as AppView;
        if (target) {
          this.switchView(target);
        }
      });
    });

    document.getElementById('pr-brand')?.addEventListener('click', (e) => {
      e.preventDefault();
      this.switchView('review');
    });

    document.getElementById('pr-account-btn')?.addEventListener('click', () => {
      this.switchView('account');
    });
    this.updateAccountButton();

    applyShellI18n(this.lang, this.langLocked);
    this.updateNavBadges();

    document.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLang = btn.dataset.lang;
        if (!nextLang) return;
        this.setAppLanguage(normalizeLang(nextLang));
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
    this.allQuizMoments = extractQuizMomentsFromRecords(records);
    this.allBlunders = extractBlundersFromRecords(records);
    this.knownSeatNames = collectKnownSeatNames(records);
    this.userNicknameEntries = getUserNicknameEntries();
    this.userNicknames = getUserNicknames();
    this.primaryModel4p = getPrimaryReviewModel('4p');
    this.primaryModel3p = getPrimaryReviewModel('3p');
    this.libModelOrder4p = getLibraryModelOrder('4p');
    this.libModelOrder3p = getLibraryModelOrder('3p');
    this.enrichedRows = buildEnrichedReviewRows(records, this.userNicknames, this.excludedStatsIds);
    const cnt4p = this.enrichedRows.filter((r) => r.mode === '4p').length;
    const cnt3p = this.enrichedRows.filter((r) => r.mode === '3p').length;
    if (this.anMode === '3p' && cnt3p === 0 && cnt4p > 0) this.anMode = '4p';
    else if (this.anMode === '4p' && cnt4p === 0 && cnt3p > 0) this.anMode = '3p';
    if (this.libPlayStyleMode === '3p' && cnt3p === 0 && cnt4p > 0) this.libPlayStyleMode = '4p';
    else if (this.libPlayStyleMode === '4p' && cnt4p === 0 && cnt3p > 0) this.libPlayStyleMode = '3p';
    if (this.userNicknames.length === 0 && this.quizSource === 'mine') {
      this.quizSource = 'all';
    }
    this.storageInfo = storageInfo;
    this.updateNavBadges();
    this.autoSelectModel();
  }

  private persistExcludedStatsIds(): void {
    try {
      localStorage.setItem('pr_excluded_stats_v1', JSON.stringify(Array.from(this.excludedStatsIds)));
    } catch {
      // ignore
    }
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
    this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
  }

  private localBookmarkKeys(): Set<string> {
    const out = new Set<string>();
    try {
      const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        for (const bm of arr) {
          if (!bm || bm.scope === 'game' || !bm.paipu_id) continue;
          out.add(`${bm.paipu_id}:${Number(bm.round_idx || 0)}:${Number(bm.step_idx || 0)}:${Number(bm.seat_id || 0)}`);
        }
      }
    } catch {
      // ignore
    }
    return out;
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

  private filteredQuizDeck(overrides?: Partial<{
    source: 'all' | 'mine' | 'bookmarks';
    mode: 'all' | '4p' | '3p';
    severity: QuizSeverityFilter;
    category: QuizCategoryFilter;
    situation: QuizSituationFilter;
    turnStage: QuizTurnStageFilter;
    sort: 'random' | 'loss' | 'recent';
    modelVersion: string;
    paipuId: string;
  }>): BlunderEntry[] {
    return filterQuizMoments(this.allQuizMoments, {
      source: overrides?.source ?? this.quizSource,
      nicknames: this.userNicknames,
      bookmarkKeys: this.localBookmarkKeys(),
      mode: overrides?.mode ?? this.blunderModeFilter,
      severity: overrides?.severity ?? this.quizSevFilter,
      category: overrides?.category ?? this.quizCatFilter,
      situation: overrides?.situation ?? this.quizSitFilter,
      turnStage: overrides?.turnStage ?? this.quizTurnFilter,
      modelVersion: overrides?.modelVersion ?? this.quizModelFilter,
      paipuId: overrides?.paipuId ?? this.quizPaipuFilter,
      sort: overrides?.sort ?? this.quizSort,
    });
  }

  private targetStorageKey(mode: '4p' | '3p'): string {
    return `pr_saved_targets_${mode}`;
  }

  private loadSavedTargetKeys(mode: '4p' | '3p'): string[] | null {
    try {
      const raw = localStorage.getItem(this.targetStorageKey(mode));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map(String);
      }
    } catch {
      // ignore
    }
    return null;
  }

  private saveTargetSelectionForCurrentMode(): void {
    const allTargets = this.availableRunTargets();
    const modesToSave: GameMode[] = this.parsedPaipu ? [this.parsedPaipu.mode] : ['4p', '3p'];
    let changed = false;
    for (const m of modesToSave) {
      const modeTargets = allTargets.filter((t) => t.model.mode === m);
      if (modeTargets.length === 0) continue;
      const chosenVersions = modeTargets
        .filter((t) => this.selectedTargetKeys.has(t.key))
        .map((t) => t.modelVersion);
      try {
        if (chosenVersions.length > 0) {
          localStorage.setItem(this.targetStorageKey(m), JSON.stringify(chosenVersions));
          changed = true;
        } else if (this.parsedPaipu && this.parsedPaipu.mode === m) {
          localStorage.removeItem(this.targetStorageKey(m));
          changed = true;
        }
      } catch {
        // ignore
      }
    }
    if (changed) {
      window.dispatchEvent(new CustomEvent('pr-state-changed'));
    }
  }

  private resolveSavedTargetKeysForMode(mode: '4p' | '3p', targets: ModelRunTarget[]): string[] {
    const saved = this.loadSavedTargetKeys(mode);
    if (!saved || !saved.length) return [];
    const modeTargets = targets.filter((t) => t.model.mode === mode);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of saved) {
      const low = raw.toLowerCase();
      const hit = modeTargets.find(
        (t) => t.modelVersion.toLowerCase() === low || t.key === raw,
      );
      if (hit && !seen.has(hit.key)) {
        seen.add(hit.key);
        out.push(hit.key);
      }
    }
    return out;
  }

  private autoSelectSeatForPaipu(paipu: ParsedPaipu): void {
    const plat = detectPlatform(paipu);
    const nickIdx = paipu.seats.findIndex((s) =>
      matchesUserNickname(s.nickname, this.userNicknames, plat, this.userNicknameEntries),
    );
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
    this.updateAccountButton();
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
          subtitle: m.mode === '3p'
            ? `순수 자가학습 · 3마 고속 AI · ${fmtBytes(m.sizeBytes)}`
            : `순수 자가학습 · 가볍고 빠른 AI · ${fmtBytes(m.sizeBytes)}`,
        });
      } else if (m.engine === 'pxr') {
        const key = `${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({
          key,
          model: m,
          modelVersion: m.version,
          title: m.label,
          subtitle: `RiichiLab 기보 + 자가학습`,
        });
      } else {
        const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
        for (const b of bots) {
          const mv = miaiModelVersionFor(m.mode, b);
          const key = `${m.id}:${b}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const trait = (m.mode === '3p' ? MIAI_BOT_TRAITS_3P[b] : MIAI_BOT_TRAITS_4P[b]) || `Miai · ${m.mode.toUpperCase()}`;
          targets.push({
            key,
            model: m,
            bot: b,
            modelVersion: mv,
            title: MIAI_BOT_LABELS[b] || `Miai ${b}`,
            subtitle: trait,
          });
        }
      }
    }
    return targets;
  }

  private autoSelectModel(reapplyForPaipu = false): void {
    const targets = this.availableRunTargets();
    const validKeys = new Set(targets.map((t) => t.key));
    for (const k of Array.from(this.selectedTargetKeys)) {
      if (!validKeys.has(k)) this.selectedTargetKeys.delete(k);
    }

    const curMode: '4p' | '3p' = this.parsedPaipu?.mode ?? '4p';
    const validSaved = this.parsedPaipu
      ? this.resolveSavedTargetKeysForMode(curMode, targets)
      : [
          ...this.resolveSavedTargetKeysForMode('4p', targets),
          ...this.resolveSavedTargetKeysForMode('3p', targets),
        ];

    // 1. Respect user's saved multi-model combination for this mode
    if (validSaved.length > 0) {
      if (reapplyForPaipu || this.selectedTargetKeys.size === 0) {
        this.selectedTargetKeys.clear();
        for (const k of validSaved) this.selectedTargetKeys.add(k);
      }
      return;
    }

    // 2. Otherwise apply user's configured primary review model for this mode,
    //    falling back to 4P rank-based default (작성 이하 -> Miai C, 혼천 -> Miai B)
    if (reapplyForPaipu || this.selectedTargetKeys.size === 0) {
      if (targets.length === 0) return;
      this.selectedTargetKeys.clear();
      const configuredPrimary = getPrimaryReviewModel(curMode).toLowerCase();
      const configuredTarget = configuredPrimary
        ? targets.find((t) => t.modelVersion.toLowerCase() === configuredPrimary)
        : undefined;
      if (configuredTarget) {
        this.selectedTargetKeys.add(configuredTarget.key);
      }
      const prism = targets.find((t) => t.model.engine === 'prism');
      const recBot = recommendedMiaiBotForPaipu(this.parsedPaipu, this.selectedSeatsMode);
      const preferredMiai =
        targets.find((t) => t.model.engine === 'miai' && t.bot === recBot) ||
        targets.find((t) => t.model.engine === 'miai' && t.bot === 'B') ||
        targets.find((t) => t.model.engine === 'miai' && t.bot === 'H');
      if (!configuredTarget) {
        if (prism) this.selectedTargetKeys.add(prism.key);
        if (preferredMiai) this.selectedTargetKeys.add(preferredMiai.key);
      }
      if (this.selectedTargetKeys.size === 0) {
        this.selectedTargetKeys.add(targets[0].key);
      }
    }
  }

  private compatibleModels(): StoredModelMeta[] {
    if (!this.parsedPaipu) return this.models;
    return this.models.filter((m) => m.mode === this.parsedPaipu!.mode);
  }

  private setGlobalStatsOnlyMine(enabled: boolean): void {
    this.statsOnlyMine = setStatsOnlyMine(enabled);
    this.libFilter.onlyMine = this.statsOnlyMine;
    this.anOnlyMine = this.statsOnlyMine;
    this.blunderOnlyMine = this.statsOnlyMine;
  }

  private syncBrowserUrlForView(v: AppView, replace = false): void {
    try {
      if (window.location.protocol === 'file:') return;
      const targetPath = pathForView(v);
      const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (currentFull === targetPath) return;
      if (replace) {
        window.history.replaceState({ view: v }, '', targetPath);
      } else {
        window.history.pushState({ view: v }, '', targetPath);
      }
    } catch {
      // ignore history errors in restricted WebViews
    }
  }

  private switchView(
    v: AppView,
    opts?: { skipHistory?: boolean; replaceHistory?: boolean },
  ): void {
    if (this.view === 'play' && v !== 'play') {
      this.livePlay?.unmount();
    }
    if ((this.view === 'viewer' || this.view === 'quiz') && v !== this.view) {
      detachActiveViewer();
      if (opts?.skipHistory) {
        clearViewerUrlParams();
      }
    }
    this.view = v;
    document.title = translateText(titleForView(v), this.lang);
    if (!opts?.skipHistory) {
      this.syncBrowserUrlForView(v, Boolean(opts?.replaceHistory));
    }
    if (v === 'quiz') {
      this.quizStage = 'setup';
      this.quizPickerOpen = false;
    }
    if (v === 'account' && !this.authProviders.discord && !this.authProviders.github && getSyncApiBase()) {
      void fetchAuthProviders().then((p) => {
        if (p.discord !== this.authProviders.discord || p.github !== this.authProviders.github) {
          this.authProviders = p;
          if (this.view === 'account') this.render();
        }
      });
    }
    this.updateNavBadges();
    this.updateBgReviewBanner();
    this.render();
  }

  private computeReviewPct(): number {
    const singlePct =
      this.progress && this.progress.total > 0
        ? Math.min(1, this.progress.completed / this.progress.total)
        : 0;
    const totalBatch = Math.max(1, this.batchTargets.length);
    return Math.min(100, Math.round(((this.batchIndex + singlePct) / totalBatch) * 100));
  }

  private updateBgReviewBanner(): void {
    const id = 'pr-bg-review-pill';
    let el = document.getElementById(id);

    const showRunning = this.running && this.view !== 'review';
    const done = !this.running ? this.completedBgReview : null;

    if (!showRunning && !done) {
      el?.remove();
      return;
    }

    if (!el) {
      el = document.createElement('div');
      el.id = id;
      el.className = 'pr-bg-pill';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }

    if (showRunning) {
      const pct = this.computeReviewPct();
      const curTarget = this.batchTargets[this.batchIndex];
      const title = curTarget ? curTarget.title : 'AI 복기';
      const batchTxt =
        this.batchTargets.length > 1
          ? ` (${Math.min(this.batchIndex + 1, this.batchTargets.length)}/${this.batchTargets.length})`
          : '';
      const detail = this.progress?.detail || '백그라운드 분석 중…';

      if (el.dataset.mode !== 'running' || el.dataset.lang !== this.lang) {
        el.dataset.mode = 'running';
        el.dataset.lang = this.lang;
        el.classList.remove('is-done');
        el.innerHTML = `
          <div class="pr-bg-pill-top" title="누르면 작게 접기 / 펼치기">
            <span class="pr-bg-dot" aria-hidden="true"></span>
            <div class="pr-bg-pill-txt">
              <strong id="pr-bg-title"></strong>
              <span id="pr-bg-detail"></span>
            </div>
            <strong class="pr-bg-pct" id="pr-bg-pct"></strong>
            <button type="button" class="pr-btn pr-btn-sm pr-bg-view-btn" id="pr-bg-view-btn">진행 보기</button>
          </div>
          <div class="pr-bg-track"><div class="pr-bg-fill" id="pr-bg-fill"></div></div>
        `;
        translateDomTree(el, this.lang);
        el.querySelector('#pr-bg-view-btn')?.addEventListener('click', (ev) => {
          ev.stopPropagation();
          this.switchView('review');
        });
        el.onclick = (ev) => {
          if ((ev.target as HTMLElement | null)?.closest('button')) return;
          el?.classList.toggle('is-minimized');
        };
      }
      const tEl = el.querySelector('#pr-bg-title');
      const dEl = el.querySelector('#pr-bg-detail');
      const pEl = el.querySelector('#pr-bg-pct');
      const fEl = el.querySelector('#pr-bg-fill') as HTMLElement | null;
      if (tEl) tEl.textContent = translateText(`백그라운드 복기 중 · ${title}${batchTxt}`, this.lang);
      if (dEl) dEl.textContent = translateText(detail, this.lang);
      if (pEl) pEl.textContent = `${pct}%`;
      if (fEl) fEl.style.width = `${pct}%`;
      return;
    }

    if (done) {
      if (el.dataset.mode !== 'done' || el.dataset.doneId !== done.result.paipu_id || el.dataset.lang !== this.lang) {
        el.dataset.mode = 'done';
        el.dataset.doneId = done.result.paipu_id;
        el.dataset.lang = this.lang;
        el.classList.remove('is-minimized');
        el.classList.add('is-done');
        el.onclick = null;
        const label =
          done.count > 1
            ? `${done.count}개 모델 비교 복기 완료 · ${done.elapsed}초`
            : `복기 완료 · ${done.elapsed}초`;
        el.innerHTML = `
          <div class="pr-bg-pill-top">
            <span class="pr-bg-done-ico" aria-hidden="true">✓</span>
            <div class="pr-bg-pill-txt">
              <strong>${esc(label)}</strong>
              <span>저장 완료 · 지금 바로 결과를 확인할 수 있습니다</span>
            </div>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-bg-open-btn">복기 열기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-bg-dismiss-btn" aria-label="닫기">×</button>
          </div>
        `;
        translateDomTree(el, this.lang);
        el.querySelector('#pr-bg-open-btn')?.addEventListener('click', () => {
          const item = this.completedBgReview;
          this.completedBgReview = null;
          this.updateBgReviewBanner();
          if (item) void this.openReviewInViewer(item.result, item.focusSeat);
        });
        el.querySelector('#pr-bg-dismiss-btn')?.addEventListener('click', () => {
          this.completedBgReview = null;
          this.updateBgReviewBanner();
        });
      }
    }
  }

  private render(): void {
    this.updateNavBadges();
    if (this.view === 'review') this.renderReviewLauncher();
    else if (this.view === 'models') this.renderModelManager();
    else if (this.view === 'library') this.renderLibrary();
    else if (this.view === 'analytics') this.renderAnalytics();
    else if (this.view === 'blunders') this.renderBlunders();
    else if (this.view === 'quiz') {
      void this.renderQuiz();
      return;
    } else if (this.view === 'play') {
      this.renderLivePlay();
      return;
    } else if (this.view === 'account') this.renderAccountPage();
    translateDomTree(this.root, this.lang);
  }

  private renderLivePlay(): void {
    if (!this.livePlay) {
      this.livePlay = new LivePlayController({
        getModels: () => this.models,
        getPlayerName: () => resolveEffectivePlayerName(this.cloudUser?.displayName),
        onGoToModels: () => this.switchView('models'),
        onOpenPaipuForReview: (paipu, humanSeat) => {
          this.parsedPaipu = paipu;
          this.paipuError = '';
          this.selectedSeatsMode = humanSeat;
          this.focusSeat = humanSeat;
          this.autoSelectModel(true);
          this.switchView('review');
          this.showToast('대국 패보를 불러왔습니다. 복기할 모델을 선택해 시작하세요.');
        },
        showToast: this.showToast,
      });
    }
    this.livePlay.mount(this.root);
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

    const previewPlatform = this.parsedPaipu ? detectPlatform(this.parsedPaipu) : 'local';
    const selectedSeatObj =
      this.parsedPaipu && typeof this.selectedSeatsMode === 'number'
        ? this.parsedPaipu.seats[this.selectedSeatsMode]
        : null;
    const selectedSeatIsReg = selectedSeatObj
      ? matchesUserNickname(
          selectedSeatObj.nickname,
          this.userNicknames,
          previewPlatform,
          this.userNicknameEntries,
        )
      : true;

    const previewHtml = this.parsedPaipu
      ? `
        <div class="pr-paipu-preview">
          <div class="pr-paipu-meta">
            <span class="pr-pill is-${this.parsedPaipu.mode}">${this.parsedPaipu.mode === '3p' ? '3인마작' : '4인마작'}</span>
            <span class="pr-pill">${this.parsedPaipu.round_type === 2 ? '동풍전' : '반장전'}</span>
            <span class="pr-pill">총 ${this.parsedPaipu.rounds.length}국</span>
            <strong class="pr-paipu-fname">${esc(this.parsedPaipu.source_name)}</strong>
            <div class="pr-paipu-meta-acts">
              ${
                this.parsedPaipu.paipu_url
                  ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-copy-preview-link" title="${esc(this.parsedPaipu.paipu_url)}">패보 링크 복사</button>`
                  : ''
              }
              <button type="button" class="pr-btn pr-btn-sm" id="pr-download-paipu-json" title="현재 패보를 JSON 파일로 저장">패보 JSON 다운</button>
            </div>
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
                const isMe = matchesUserNickname(
                  s.nickname,
                  this.userNicknames,
                  previewPlatform,
                  this.userNicknameEntries,
                );
                const isUrlSeat = this.parsedPaipu?.preferred_seat === i;
                return `
              <button type="button" class="pr-seat-chip ${this.selectedSeatsMode === i ? 'is-active' : ''}" data-seat-pick="${i}" title="${esc(s.dan ? `${s.nickname} (${s.dan})` : s.nickname)}">
                <span class="pr-seat-main">
                  <span class="pr-seat-idx">${i + 1}.</span>
                  <span class="pr-seat-name">${esc(s.nickname)}</span>
                </span>
                <span class="pr-seat-badges">
                  ${s.dan ? `<span class="pr-seat-dan-tag">${esc(s.dan)}</span>` : ''}
                  ${isMe ? '<span class="pr-seat-me-tag">내 계정</span>' : isUrlSeat ? '<span class="pr-seat-me-tag">패보 시점</span>' : ''}
                </span>
              </button>
            `;
              })
              .join('')}
            <button type="button" class="pr-seat-chip is-all ${this.selectedSeatsMode === 'all' ? 'is-active' : ''}" data-seat-pick="all">
              <span class="pr-seat-main">전체 좌석 복기</span>
            </button>
          </div>
          <div class="pr-nick-inline">
            <span class="pr-nick-inline-lbl">등록 닉네임</span>
            ${
              this.userNicknameEntries.length > 0
                ? this.userNicknameEntries
                    .map(
                      (e) =>
                        `<span class="pr-nick-chip is-compact">${e.platform !== 'all' ? `<span class="pr-nick-plat-mini">${esc(NICKNAME_PLATFORM_LABELS[e.platform])}</span>` : ''}${esc(e.name)}<button type="button" data-review-del-nick="${esc(e.name)}" data-review-del-plat="${e.platform}" aria-label="삭제">×</button></span>`,
                    )
                    .join('')
                : `<span class="pr-muted" style="font-size:0.82rem">닉네임을 등록하면 자동 선택됩니다</span>`
            }
            <div class="pr-nick-inline-add">
              <input type="text" id="pr-review-nick-input" class="pr-input pr-input-xs" placeholder="${esc(previewPlatform !== 'local' ? `${PLATFORM_LABELS[previewPlatform]} 닉네임 추가` : '부계·타 플랫폼 닉네임 추가')}" />
              <button type="button" class="pr-btn pr-btn-sm" id="pr-review-nick-add">추가</button>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-review-goto-account">계정 설정</button>
            </div>
          </div>
        </div>
      `
      : '';

    const splitTargetMeta = (t: (typeof targets)[number]) => {
      const mv = String(t.modelVersion || '').toLowerCase();
      if (mv.includes('prism')) {
        return { name: 'Epsilon Prism', tag: '순수 자가학습' };
      }
      if (mv.startsWith('pxr')) {
        return { name: 'PxR', tag: 'RiichiLab + 자가학습' };
      }
      const parts = String(t.title || '').split('·').map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        return { name: parts[0], tag: parts.slice(1).join(' · ') };
      }
      return { name: t.title, tag: '' };
    };
    const renderTargetCard = (t: (typeof targets)[number]) => {
      const sel = this.selectedTargetKeys.has(t.key);
      const doneRec = this.parsedPaipu
        ? this.hasExistingReviewForTarget(this.parsedPaipu.paipu_id, t.modelVersion)
        : undefined;
      const modePill = !this.parsedPaipu
        ? `<span class="pr-mp-mode is-${t.model.mode}">${t.model.mode.toUpperCase()}</span>`
        : '';
      const meta = splitTargetMeta(t);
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
              <span class="pr-mp-name-txt">${esc(meta.name)}</span>
              ${modePill}
              ${doneRec ? '<span class="pr-done-badge">완료</span>' : ''}
            </div>
            ${meta.tag ? `<div class="pr-model-pick-tag">${esc(meta.tag)}</div>` : ''}
            <div class="pr-model-pick-sub">${esc(t.subtitle)}</div>
          </div>
        </button>
      `;
    };
    const targets4p = !this.parsedPaipu ? targets.filter((t) => t.model.mode === '4p') : [];
    const targets3p = !this.parsedPaipu ? targets.filter((t) => t.model.mode === '3p') : [];
    const splitByMode = !this.parsedPaipu && targets4p.length > 0 && targets3p.length > 0;
    const gridCls = `pr-model-pick-grid${this.reviewModelDescOpen ? ' has-desc' : ' is-slim'}`;
    const modelPickerHtml = targets.length
      ? splitByMode
        ? `
          <div class="pr-mp-mode-group">
            <div class="pr-mp-mode-sep is-4p"><span>4인 마작 · 4P</span><i></i></div>
            <div class="${gridCls}">${targets4p.map(renderTargetCard).join('')}</div>
          </div>
          <div class="pr-mp-mode-group">
            <div class="pr-mp-mode-sep is-3p"><span>3인 마작 · 3P</span><i></i></div>
            <div class="${gridCls}">${targets3p.map(renderTargetCard).join('')}</div>
          </div>
        `
        : `<div class="${gridCls}">${targets.map(renderTargetCard).join('')}</div>`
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

    const notifRowHtml = (() => {
      if (isAndroidNativeApp()) {
        return `<div class="pr-bg-notif-line is-ok"><span>✓ 완료 시 기기 알림으로 알려드립니다 (알림 권한 허용 시)</span></div>`;
      }
      if (typeof Notification === 'undefined') return '';
      if (Notification.permission === 'granted') {
        return `<div class="pr-bg-notif-line is-ok"><span>✓ 완료 알림 활성 · 복기가 끝나면 알림으로 알려드립니다.</span></div>`;
      }
      if (Notification.permission === 'denied') {
        return `<div class="pr-bg-notif-line is-muted"><span>브라우저 알림이 차단되어 있습니다 · 사이트 설정에서 알림을 허용하면 완료 시 알려드립니다.</span></div>`;
      }
      return `
        <div class="pr-bg-notif-line">
          <span>알림을 허용하면 다른 작업을 하다가도 복기 완료 알림을 받을 수 있습니다.</span>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-req-notif-btn">완료 알림 켜기</button>
        </div>
      `;
    })();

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
          <div class="pr-progress-track"><div class="pr-progress-fill" id="pr-prog-fill" style="width:${pct}%"></div></div>
          <div class="pr-progress-detail">
            <span id="pr-prog-detail">${esc(this.progress?.detail || '초기화 중…')}</span>
            <span id="pr-prog-meta">${pct}% · ${elapsedSec}초</span>
          </div>
          ${batchChipsHtml}
          <div class="pr-bg-hint-box">
            <strong>백그라운드에서도 복기가 계속 진행됩니다.</strong>
            <span>${
              isAndroidNativeApp()
                ? '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하거나 앱을 잠시 내려두셔도 복기가 멈추지 않습니다.'
                : '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하셔도 복기가 멈추지 않습니다.'
            }</span>
            ${notifRowHtml}
          </div>
        </div>
      `
      : '';

    const miniGhLinkHtml = `
            <a
              href="https://github.com/Hot6Mania/paipu-review"
              target="_blank"
              rel="noopener noreferrer"
              class="pr-mini-gh"
              title="GitHub"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.77.11 3.06.74.81 1.19 1.84 1.19 3.1 0 4.43-2.69 5.41-5.26 5.69.41.36.78 1.07.78 2.15 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/>
              </svg>
              <span>GitHub</span>
            </a>
    `;

    const webDownloadBadgesHtml = !isNativeApp()
      ? `
          <div class="pr-app-dl-badges" aria-label="네이티브 앱 다운로드">
            <a
              href="${esc(this.webAppDownloads.windowsUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              class="pr-dl-badge is-windows"
              title="Windows 네이티브 설치파일 다운로드 (AVX2/AVX-512 고속 복기 · 자동 업데이트)"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M3 5.55 10.35 4.5v7.05H3V5.55Zm0 12.9 7.35 1.05v-7H3v5.95Zm8.25 1.18L21 21v-8.45h-9.75v7.08Zm0-15.26v7.18H21V3l-9.75 1.37Z"/>
              </svg>
              <span>Windows 앱 다운로드</span>
              ${this.webAppDownloads.windowsVer ? `<span class="pr-dl-badge-ver">${esc(this.webAppDownloads.windowsVer)}</span>` : ''}
            </a>
            <a
              href="${esc(this.webAppDownloads.androidUrl)}"
              target="_blank"
              rel="noopener noreferrer"
              class="pr-dl-badge is-android"
              title="Android APK 다운로드 (ARM64 NEON 고속 복기 · 자동 업데이트)"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M17.6 9.48 19.44 6.3a.38.38 0 0 0-.14-.52.38.38 0 0 0-.52.14l-1.88 3.24a11.46 11.46 0 0 0-9.8 0L5.22 5.92a.38.38 0 0 0-.52-.14.38.38 0 0 0-.14.52L6.4 9.48A10.8 10.8 0 0 0 1 18.5h22a10.8 10.8 0 0 0-5.4-9.02ZM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z"/>
              </svg>
              <span>Android APK 다운로드</span>
              ${this.webAppDownloads.androidVer ? `<span class="pr-dl-badge-ver">${esc(this.webAppDownloads.androidVer)}</span>` : ''}
            </a>
            ${miniGhLinkHtml}
          </div>
        `
      : `<div class="pr-app-dl-badges">${miniGhLinkHtml}</div>`;

    this.root.innerHTML = `
      <section class="pr-hero">
        <div>
          <h1>로컬 AI 패보 복기</h1>
          <p>
            로컬에 저장된 <strong>Epsilon-Prism</strong>, <strong>Miai</strong>, <strong>PxR</strong> 모델로 서버 없이 패보를 복기합니다.
          </p>
          ${webDownloadBadgesHtml}
        </div>
        <div class="pr-hero-actions">
          <button type="button" class="pr-btn" id="pr-goto-models">
            로컬 모델 · ${this.models.length}
          </button>
        </div>
      </section>

      <div class="pr-grid pr-review-home-grid">
        <section class="pr-card pr-review-step-card">
          <div class="pr-card-head">
            <h2><span class="pr-step-badge">1</span>패보 불러오기</h2>
          </div>

          <div class="pr-url-box">
            <div class="pr-url-head">
              <span class="pr-url-title">패보 URL · ID 변환</span>
              ${
                !this.convertApiUrl
                  ? `<button type="button" class="pr-api-toggle" id="pr-toggle-api-panel">
                      <span class="pr-status-dot"></span>
                      <span>변환 API 설정</span>
                    </button>`
                  : ''
              }
            </div>
            <div class="pr-input-row">
              <input
                type="text"
                id="pr-url-input"
                class="pr-input"
                value="${esc(this.paipuUrlInput)}"
                placeholder="작혼·천봉·마작일번가·홀로마작 URL 또는 패보 ID"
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

          ${this.paipuError ? `<div class="pr-error">${esc(this.paipuError)}</div>` : ''}
          ${previewHtml}

          <details class="pr-fold pr-paipu-file-fold">
            <summary>파일 · JSONL 텍스트로 불러오기</summary>
            <div class="pr-paipu-file-fold-body">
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
            </div>
          </details>
        </section>

        <section class="pr-card pr-review-step-card">
          <div class="pr-card-head">
            <h2><span class="pr-step-badge">2</span>모델 선택 및 복기</h2>
          </div>

          <div class="pr-field">
            <div class="pr-model-pick-head">
              <label>로컬 모델 (${selectedTargets.length}/${targets.length})</label>
              ${
                targets.length > 0
                  ? `
                <div class="pr-model-pick-actions">
                  <button type="button" class="pr-btn pr-btn-sm pr-mob-desc-tog${this.reviewModelDescOpen ? ' pr-btn-primary' : ''}" id="pr-toggle-model-desc">${this.reviewModelDescOpen ? '설명 접기' : '설명 보기'}</button>
                  ${targets.length > 1 ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-select-all-models">전체</button><button type="button" class="pr-btn pr-btn-sm" id="pr-clear-models">해제</button>` : ''}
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
              class="pr-btn pr-btn-primary${this.running ? ' pr-btn-progress' : ''}"
              id="pr-run-review-btn"
              style="flex:1${this.running ? `;--pr-progress:${pct}%` : ''}"
              ${!this.parsedPaipu || selectedTargets.length === 0 || this.running ? 'disabled' : ''}
            >
              <span id="pr-run-review-btn-lbl">${
                this.running
                  ? `복기 실행 중… ${pct}%`
                  : this.parsedPaipu && selectedTargets.length > 1
                    ? `${selectedTargets.length}개 모델 동시 비교 복기 시작`
                    : '복기 시작'
              }</span>
            </button>
            ${
              targets.length === 0
                ? `<button type="button" class="pr-btn" id="pr-quick-add-model">모델 관리 →</button>`
                : ''
            }
          </div>

          ${
            targets.length === 0 || this.batchDownloadTotal > 0
              ? (() => {
                  const targetMode = this.parsedPaipu?.mode;
                  const suggested = OFFICIAL_MODEL_CATALOG.filter(
                    (c) => !targetMode || c.mode === targetMode,
                  );
                  const dlPct =
                    this.downloadTotal > 0
                      ? Math.min(100, Math.round((this.downloadLoaded / this.downloadTotal) * 100))
                      : 0;
                  const activeDl = suggested.find((c) => c.id === this.downloadingId);
                  const missingSuggested = suggested.filter(
                    (c) => !isCatalogModelInstalled(c, this.models),
                  );
                  const totalSuggestedBytes = missingSuggested.reduce((s, c) => s + c.sizeBytes, 0);
                  return `
                    <div class="pr-quick-dl-box">
                      <div class="pr-quick-dl-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
                        <span>공식 모델 바로 받기</span>
                        ${
                          missingSuggested.length > 1 || this.batchDownloadTotal > 0
                            ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-quick-dl-all" title="${esc(fmtBytes(totalSuggestedBytes))}" ${this.modelBusy ? 'disabled' : ''}>
                                ${SVG_DOWNLOAD}
                                <span>${
                                  this.batchDownloadTotal > 0
                                    ? `전부 받는 중 (${Math.min(this.batchDownloadIndex + 1, this.batchDownloadTotal)}/${this.batchDownloadTotal})…`
                                    : `전부 받기 (${missingSuggested.length})`
                                }</span>
                              </button>`
                            : ''
                        }
                      </div>
                      <div class="pr-quick-dl-row">
                        ${suggested
                          .map(
                            (c) => `
                          <button type="button" class="pr-btn pr-btn-sm" data-dl-catalog="${esc(c.id)}" ${this.modelBusy ? 'disabled' : ''}>
                            ${SVG_DOWNLOAD}
                            <span data-dl-btn-lbl="${esc(c.id)}">${this.downloadingId === c.id ? `받는 중 ${dlPct}%` : `${esc(c.name)} · ${esc(c.sizeLabel)}`}</span>
                          </button>
                        `,
                          )
                          .join('')}
                      </div>
                      ${
                        activeDl
                          ? this.renderDownloadProgressHtml(activeDl)
                          : ''
                      }
                    </div>
                  `;
                })()
              : ''
          }

          ${this.modelError ? `<div class="pr-error">${esc(this.modelError)}</div>` : ''}
          ${this.runError ? `<div class="pr-error">${esc(this.runError)}</div>` : ''}
          ${progressHtml}

          <details class="pr-fold pr-guide-fold">
            <summary>사용 방법</summary>
            <div class="pr-guide-box" style="margin-top:8px">
              1. 작혼·천봉 패보 URL을 입력하거나 MJAI JSONL, 천봉 JSON 파일을 불러옵니다.<br />
              2. <strong>로컬 모델</strong> 탭에서 Epsilon-Prism, Miai 또는 PxR 모델을 내려받거나 직접 등록합니다.<br />
              3. 복기를 시작하면 퀴즈 모드와 국면 편집까지 브라우저 안에서 바로 동작합니다.
            </div>
          </details>
        </section>
      </div>

      <div class="pr-play-start-fab pr-review-run-fab">
        ${(() => {
          if (selectedTargets.length === 0) return '';
          const sel4p = selectedTargets.filter((t) => t.model.mode === '4p');
          const sel3p = selectedTargets.filter((t) => t.model.mode === '3p');
          const hasBothModes = sel4p.length > 0 && sel3p.length > 0;
          const sortForMode = (list: typeof selectedTargets, m: '4p' | '3p') => {
            const priMv = (m === '3p' ? this.primaryModel3p : this.primaryModel4p).toLowerCase();
            const ordList = (m === '3p' ? this.libModelOrder3p : this.libModelOrder4p).map((x) => x.toLowerCase());
            const priRank = (mv: string) => {
              const low = mv.toLowerCase();
              if (priMv && low === priMv) return -1000;
              const oi = ordList.indexOf(low);
              if (oi !== -1) return oi;
              if (low === 'miai-b' || low === 'miai-3p-b') return 100;
              if (low.includes('prism')) return 110;
              if (low.endsWith('-a')) return 120;
              if (low.endsWith('-c')) return 130;
              if (low.endsWith('-h')) return 140;
              if (low.startsWith('pxr')) return 150;
              return 200;
            };
            return { priMv, sorted: [...list].sort((a, b) => priRank(a.modelVersion) - priRank(b.modelVersion)) };
          };
          const abbrOf = (t: (typeof targets)[number]) => {
            const low = t.modelVersion.toLowerCase();
            let lbl = t.title.slice(0, 3);
            let cls = 'is-prism';
            if (low.includes('prism')) { lbl = 'Pr'; cls = 'is-prism'; }
            else if (low.includes('miai') && low.endsWith('-a')) { lbl = 'MA'; cls = 'is-miai-a'; }
            else if (low.includes('miai') && low.endsWith('-b')) { lbl = 'MB'; cls = 'is-miai-b'; }
            else if (low.includes('miai') && low.endsWith('-c')) { lbl = 'MC'; cls = 'is-miai-c'; }
            else if (low.includes('miai') && low.endsWith('-h')) { lbl = 'MH'; cls = 'is-miai-h'; }
            else if (low.startsWith('pxr')) { lbl = 'Px'; cls = 'is-pxr'; }
            return { lbl, cls };
          };
          const renderChipGroup = (list: typeof selectedTargets, m: '4p' | '3p', showModeTag: boolean) => {
            const { priMv, sorted } = sortForMode(list, m);
            const chips = sorted
              .map((t, idx) => {
                const { lbl, cls } = abbrOf(t);
                const isMain = idx === 0 && (Boolean(priMv && t.modelVersion.toLowerCase() === priMv) || sorted.length > 1);
                return `<span class="pr-rfm-chip ${cls}${isMain ? ' is-main' : ''}"><i class="pr-rfm-dot"></i>${esc(lbl)}</span>`;
              })
              .join('');
            return showModeTag
              ? `<span class="pr-rfm-group"><span class="pr-rfm-mode is-${m}">${m.toUpperCase()}</span>${chips}</span>`
              : chips;
          };
          return `
            <div class="pr-run-fab-models${hasBothModes ? ' has-split' : ''}" aria-label="선택된 모델">
              ${
                hasBothModes
                  ? `${renderChipGroup(sel4p, '4p', true)}<span class="pr-rfm-sep" aria-hidden="true"></span>${renderChipGroup(sel3p, '3p', true)}`
                  : renderChipGroup(
                      selectedTargets,
                      sel3p.length > 0 && sel4p.length === 0 ? '3p' : '4p',
                      false,
                    )
              }
            </div>
          `;
        })()}
        <button
          type="button"
          class="pr-btn pr-btn-primary pr-play-start-fab-btn${this.running ? ' pr-btn-progress' : ''}"
          id="pr-run-review-fab"
          style="${this.running ? `--pr-progress:${pct}%` : ''}"
          ${!this.parsedPaipu || selectedTargets.length === 0 || this.running ? 'disabled' : ''}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
          <span id="pr-run-review-fab-lbl">${
            this.running
              ? `복기 실행 중… ${pct}%`
              : this.parsedPaipu && selectedTargets.length > 1
                ? `${selectedTargets.length}개 복기 시작`
                : '복기 시작'
          }</span>
        </button>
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

    document.getElementById('pr-download-paipu-json')?.addEventListener('click', () => {
      const p = this.parsedPaipu;
      if (!p) return;
      const baseName = (p.source_name || p.paipu_id || 'paipu').replace(/\.(json|jsonl|txt)$/i, '');
      const hasRawJson = Boolean(p.raw_json && p.raw_json.trim().startsWith('{'));
      const content = hasRawJson
        ? (() => {
            try {
              return JSON.stringify(JSON.parse(p.raw_json!), null, 2);
            } catch {
              return p.raw_json!;
            }
          })()
        : JSON.stringify(
            {
              paipu_id: p.paipu_id,
              source_name: p.source_name,
              paipu_url: p.paipu_url,
              mode: p.mode,
              round_type: p.round_type,
              seats: p.seats,
              events: p.events,
            },
            null,
            2,
          );
      const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${baseName}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.showToast(`패보 JSON 저장됨: ${baseName}.json`);
    });

    document.getElementById('pr-toggle-api-panel')?.addEventListener('click', () => {
      this.convertApiPanelOpen = !this.convertApiPanelOpen;
      this.render();
    });

    const tryAutoLoadPastedPaipu = (rawText: string) => {
      const val = rawText.trim();
      if (!val || this.convertingUrl) return;
      if (isLikelyPaipuUrlOrId(val)) {
        this.paipuUrlInput = val;
        if (this.convertApiUrl) {
          void this.handleConvertPaipuUrl();
        }
        return;
      }
      if (
        (val.startsWith('{') && (val.includes('"log"') || val.includes('"type"'))) ||
        (val.startsWith('[') && val.includes('"type"'))
      ) {
        void this.handlePaipuText(val, 'pasted_paipu.jsonl');
      }
    };

    const urlInput = document.getElementById('pr-url-input') as HTMLInputElement | null;
    urlInput?.addEventListener('input', (ev) => {
      const prevLen = this.paipuUrlInput.length;
      this.paipuUrlInput = urlInput.value;
      const inputType = (ev as InputEvent).inputType || '';
      const jumped = urlInput.value.trim().length >= 16 && urlInput.value.length - prevLen >= 16;
      if (inputType === 'insertFromPaste' || jumped) {
        tryAutoLoadPastedPaipu(urlInput.value);
      }
    });
    urlInput?.addEventListener('paste', (ev) => {
      const clip = ev.clipboardData?.getData('text') || '';
      window.setTimeout(() => {
        const val = urlInput.value || clip;
        this.paipuUrlInput = val;
        tryAutoLoadPastedPaipu(val);
      }, 0);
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

    const pasteArea = document.getElementById('pr-paipu-paste') as HTMLTextAreaElement | null;
    pasteArea?.addEventListener('paste', (ev) => {
      const clip = ev.clipboardData?.getData('text') || '';
      window.setTimeout(() => {
        const val = pasteArea.value || clip;
        tryAutoLoadPastedPaipu(val);
      }, 0);
    });
    document.getElementById('pr-parse-paste-btn')?.addEventListener('click', () => {
      if (pasteArea) void this.handlePaipuText(pasteArea.value, 'pasted_paipu.jsonl');
    });

    document.getElementById('pr-open-existing-review')?.addEventListener('click', () => {
      if (!this.parsedPaipu) return;
      const existing = this.existingReviewsForPaipu(this.parsedPaipu.paipu_id);
      if (!existing.length) return;
      const prefModel = getPrimaryReviewModel(this.parsedPaipu.mode).toLowerCase();
      const chosen =
        (prefModel
          ? existing.find((r) => r.model_version.toLowerCase() === prefModel)
          : undefined) || existing[0];
      const seatToOpen = typeof this.selectedSeatsMode === 'number' ? this.selectedSeatsMode : (chosen.focus_seat ?? 0);
      void this.openReviewInViewer(chosen.payload, seatToOpen);
    });

    document.getElementById('pr-quick-add-nick')?.addEventListener('click', (ev) => {
      const nick = (ev.currentTarget as HTMLButtonElement).dataset.nick || '';
      if (!nick) return;
      const detected = this.parsedPaipu ? detectPlatform(this.parsedPaipu) : 'local';
      const plat: NicknamePlatform = detected === 'local' ? 'all' : detected;
      this.userNicknames = addUserNickname(nick, plat);
      this.userNicknameEntries = getUserNicknameEntries();
      if (this.parsedPaipu) {
        this.autoSelectSeatForPaipu(this.parsedPaipu);
        this.autoSelectModel(true);
      }
      this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
      this.updateNavBadges();
      this.showToast(`${NICKNAME_PLATFORM_LABELS[plat]} 닉네임에 "${nick}" 등록됨`);
      this.render();
    });

    const addReviewNick = () => {
      const inp = document.getElementById('pr-review-nick-input') as HTMLInputElement | null;
      const val = inp?.value.trim() || '';
      if (!val) return;
      const detected = this.parsedPaipu ? detectPlatform(this.parsedPaipu) : 'local';
      const plat: NicknamePlatform = detected === 'local' ? 'all' : detected;
      this.userNicknames = addUserNickname(val, plat);
      this.userNicknameEntries = getUserNicknameEntries();
      if (this.parsedPaipu) {
        this.autoSelectSeatForPaipu(this.parsedPaipu);
        this.autoSelectModel(true);
      }
      this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
      this.updateNavBadges();
      this.showToast(`${NICKNAME_PLATFORM_LABELS[plat]} 닉네임 "${val}" 등록됨`);
      this.render();
    };
    document.getElementById('pr-review-nick-add')?.addEventListener('click', addReviewNick);
    document.getElementById('pr-review-goto-account')?.addEventListener('click', () => this.switchView('account'));
    document.getElementById('pr-review-nick-input')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        addReviewNick();
      }
    });
    document.querySelectorAll<HTMLButtonElement>('[data-review-del-nick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nick = btn.dataset.reviewDelNick || '';
        const plat = btn.dataset.reviewDelPlat
          ? normalizeNicknamePlatform(btn.dataset.reviewDelPlat)
          : undefined;
        if (!nick) return;
        this.userNicknames = removeUserNickname(nick, plat);
        this.userNicknameEntries = getUserNicknameEntries();
        this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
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
        this.autoSelectModel(true);
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-target-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.targetKey;
        if (!key || this.running) return;
        if (this.selectedTargetKeys.has(key)) this.selectedTargetKeys.delete(key);
        else this.selectedTargetKeys.add(key);
        this.saveTargetSelectionForCurrentMode();
        this.render();
      });
    });

    document.getElementById('pr-select-all-models')?.addEventListener('click', () => {
      if (this.running) return;
      for (const t of this.availableRunTargets()) this.selectedTargetKeys.add(t.key);
      this.saveTargetSelectionForCurrentMode();
      this.render();
    });

    document.getElementById('pr-clear-models')?.addEventListener('click', () => {
      if (this.running) return;
      this.selectedTargetKeys.clear();
      this.saveTargetSelectionForCurrentMode();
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

    document.getElementById('pr-toggle-model-desc')?.addEventListener('click', () => {
      this.reviewModelDescOpen = !this.reviewModelDescOpen;
      this.render();
    });

    document.getElementById('pr-run-review-btn')?.addEventListener('click', () => {
      void this.startLocalReview();
    });
    document.getElementById('pr-run-review-fab')?.addEventListener('click', () => {
      void this.startLocalReview();
    });

    document.getElementById('pr-req-notif-btn')?.addEventListener('click', async () => {
      if (typeof Notification === 'undefined') return;
      try {
        const res = await Notification.requestPermission();
        if (res === 'granted') {
          this.showToast('완료 알림이 활성화되었습니다. 복기가 끝나면 알려드립니다.');
        } else if (res === 'denied') {
          this.showToast('브라우저 알림 권한이 거부되었습니다. 브라우저 설정에서 변경할 수 있습니다.');
        }
        if (this.view === 'review') this.render();
      } catch {
        // ignore
      }
    });

    document.querySelectorAll<HTMLButtonElement>('[data-dl-catalog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = OFFICIAL_MODEL_CATALOG.find((c) => c.id === btn.dataset.dlCatalog);
        if (entry) void this.handleCatalogDownload(entry);
      });
    });

    document.getElementById('pr-quick-dl-all')?.addEventListener('click', () => {
      const targetMode = this.parsedPaipu?.mode;
      const suggested = OFFICIAL_MODEL_CATALOG.filter((c) => !targetMode || c.mode === targetMode);
      void this.handleCatalogDownloadAll(suggested);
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
      this.autoSelectModel(true);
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
    if (file.size > MAX_PAIPU_UPLOAD_BYTES) {
      this.paipuError = `패보 파일이 너무 큽니다 (최대 ${Math.round(MAX_PAIPU_UPLOAD_BYTES / (1024 * 1024))}MB).`;
      this.render();
      return;
    }
    const text = await file.text();
    await this.handlePaipuText(text, file.name);
  }

  private async handlePaipuText(text: string, sourceName: string): Promise<void> {
    this.paipuError = '';
    if (text.length > MAX_PAIPU_UPLOAD_BYTES) {
      this.paipuError = `패보 데이터가 너무 큽니다 (최대 ${Math.round(MAX_PAIPU_UPLOAD_BYTES / (1024 * 1024))}MB).`;
      this.render();
      return;
    }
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
        const parsed = safeJsonParse<unknown>(trimmed);
        const rev = sanitizeImportedReview(parsed);
        if (rev) {
          rev.seat_summaries = rev.seat_summaries ?? summarizeReviewSeats(rev);
          const rec = await saveReviewToLibrary(rev, { sourceName });
          await this.refreshData();
          this.showToast('저장된 복기 결과를 불러왔습니다.');
          await this.openReviewInViewer(rec.payload, rec.focus_seat ?? 0);
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('허용')) {
          this.paipuError = err.message;
          this.render();
          return;
        }
        // Not a ReviewResultV1 JSON; fall through to MJAI/Tenhou parser
      }
    }

    try {
      this.parsedPaipu = parseMjaiJsonlText(trimmed, sourceName);
      this.autoSelectSeatForPaipu(this.parsedPaipu);
      this.autoSelectModel(true);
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
    this.saveTargetSelectionForCurrentMode();

    // Snapshot paipu & seat so user can freely switch tabs or browse other items while running
    const activePaipu = this.parsedPaipu;
    const activeFocusSeat = this.focusSeat;
    const seatsToAnalyze =
      this.selectedSeatsMode === 'all' ? undefined : [this.selectedSeatsMode];

    this.running = true;
    this.completedBgReview = null;
    this.runError = '';
    this.runStartedAt = performance.now();
    this.batchTargets = targets;
    this.batchIndex = 0;
    this.batchDoneKeys = new Set();
    this.progress = { stage: 'loading_model', completed: 0, total: 1, detail: '브라우저 저장소에서 모델 읽는 중…' };
    this.showToast('복기 시작 · 다른 탭이나 백그라운드에서도 계속 진행됩니다.');
    this.updateBgReviewBanner();
    if (this.view === 'review') this.render();

    // Ask web notification permission on user gesture (mobile/desktop browsers) if not yet decided
    if (!isAndroidNativeApp() && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        void Notification.requestPermission().then(() => {
          if (this.running && this.view === 'review') this.render();
        });
      } catch {
        // ignore
      }
    }

    // Keep mobile browser awake & Android foreground service active across the entire review batch
    try {
      const wl = (navigator as unknown as { wakeLock?: { request(t: string): Promise<{ release(): Promise<void> }> } }).wakeLock;
      if (wl) {
        this.screenWakeLock = await wl.request('screen');
      }
    } catch {
      this.screenWakeLock = null;
    }
    startNativeBackgroundTask('AI 복기 진행 중', `${targets[0].title} 준비 중…`);

    let finishedCleanly = false;
    try {
      const completedReviews: ReviewResultV1[] = [];
      const bytesCache = new Map<string, Uint8Array>();

      const emitProgress = (targetTitle: string, p: ReviewProgress) => {
        this.progress = p;
        updateNativeBackgroundTask(
          `${targetTitle} 복기 중`,
          p.detail || '',
          p.completed,
          p.total,
        );
        this.updateBgReviewBanner();
        // Only update launcher when user is viewing it; never interrupt quiz / live play / viewer / library
        if (this.view === 'review') {
          const pct = this.computeReviewPct();
          const elapsedSec = Math.max(0, Math.round((performance.now() - this.runStartedAt) / 1000));
          const runBtn = document.getElementById('pr-run-review-btn');
          const runLbl = document.getElementById('pr-run-review-btn-lbl');
          const fabBtn = document.getElementById('pr-run-review-fab');
          const fabLbl = document.getElementById('pr-run-review-fab-lbl');
          const progFill = document.getElementById('pr-prog-fill');
          const progDetail = document.getElementById('pr-prog-detail');
          const progMeta = document.getElementById('pr-prog-meta');
          if (runBtn?.classList.contains('pr-btn-progress') && progFill) {
            runBtn.style.setProperty('--pr-progress', `${pct}%`);
            if (runLbl) runLbl.textContent = translateText(`복기 실행 중… ${pct}%`, this.lang);
            if (fabBtn?.classList.contains('pr-btn-progress')) {
              fabBtn.style.setProperty('--pr-progress', `${pct}%`);
            }
            if (fabLbl) fabLbl.textContent = translateText(`복기 실행 중… ${pct}%`, this.lang);
            progFill.style.width = `${pct}%`;
            if (progDetail) progDetail.textContent = translateText(p.detail || '초기화 중…', this.lang);
            if (progMeta) progMeta.textContent = translateText(`${pct}% · ${elapsedSec}초`, this.lang);
          } else {
            this.render();
          }
        }
      };

      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        this.batchIndex = i;
        startNativeBackgroundTask(`${target.title} 복기 중`, `${target.title} 로드 중…`);
        emitProgress(target.title, {
          stage: 'loading_model',
          completed: 0,
          total: 1,
          detail: `${target.title} 로드 중…`,
        });

        let weightsBytes = bytesCache.get(target.model.id);
        if (!weightsBytes) {
          weightsBytes = await loadModelBytes(target.model.id);
          bytesCache.set(target.model.id, weightsBytes);
        }

        const result =
          target.model.engine === 'miai'
            ? await runMiaiReview({
                paipu: activePaipu,
                modelId: target.model.id,
                modelBytes: weightsBytes,
                bot: target.bot ?? 'B',
                modelVersion: target.modelVersion,
                seatsToAnalyze,
                backend: this.selectedMiaiBackend,
                onProgress: (p) => emitProgress(target.title, p),
              })
            : target.model.engine === 'pxr'
              ? await runPxrReview({
                  paipu: activePaipu,
                  modelId: target.model.id,
                  ptBytes: weightsBytes,
                  modelVersion: target.modelVersion,
                  seatsToAnalyze,
                  onProgress: (p) => emitProgress(target.title, p),
                })
              : await runPrismReview({
                  paipu: activePaipu,
                  modelId: target.model.id,
                  modelJson: target.model.modelJson ?? {},
                  weightsBytes,
                  modelVersion: target.modelVersion,
                  seatsToAnalyze,
                  onProgress: (p) => emitProgress(target.title, p),
                });

        await saveReviewToLibrary(result, {
          focusSeat: activeFocusSeat,
          sourceName: activePaipu.source_name,
        });
        completedReviews.push(result);
        this.batchDoneKeys.add(target.key);
        this.updateBgReviewBanner();
        if (this.view === 'review') this.render();
      }

      const elapsed = ((performance.now() - this.runStartedAt) / 1000).toFixed(1);
      await this.refreshData();
      this.running = false;
      this.progress = null;
      this.batchTargets = [];
      this.batchDoneKeys = new Set();
      finishedCleanly = true;

      const doneMsg =
        completedReviews.length > 1
          ? `${completedReviews.length}개 모델 비교 복기 완료 · ${elapsed}초`
          : `복기 완료 · ${elapsed}초`;
      notifyNativeReviewComplete('AI 복기 완료', doneMsg);

      const prefModel = getPrimaryReviewModel(completedReviews[0].mode).toLowerCase();
      const primaryResult =
        (prefModel
          ? completedReviews.find((r) => r.model_version.toLowerCase() === prefModel)
          : undefined) || completedReviews[0];

      // Fire Web Notification & gentle vibration on mobile/desktop browsers when backgrounded or on another tab
      if (!isAndroidNativeApp() && (document.hidden || this.view !== 'review')) {
        try {
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([120, 60, 120]);
          }
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            const n = new Notification('paipu-review · AI 복기 완료', {
              body: `${doneMsg} · 탭하여 결과를 확인하세요.`,
              icon: '/apple-touch-icon.png',
              tag: 'paipu-review-done',
            });
            n.onclick = () => {
              try {
                window.focus();
              } catch {
                // ignore
              }
              n.close();
              const pending = this.completedBgReview;
              if (pending) {
                this.completedBgReview = null;
                this.updateBgReviewBanner();
                void this.openReviewInViewer(pending.result, pending.focusSeat);
              }
            };
          }
        } catch {
          // ignore
        }
      }

      if (this.view === 'review') {
        this.showToast(doneMsg);
        this.updateBgReviewBanner();
        await this.openReviewInViewer(primaryResult, activeFocusSeat);
      } else {
        // User is busy in another tab (quiz / AI play / library / viewer) -> offer non-intrusive open banner
        this.completedBgReview = {
          result: primaryResult,
          focusSeat: activeFocusSeat,
          elapsed,
          count: completedReviews.length,
        };
        this.updateNavBadges();
        this.updateBgReviewBanner();
        this.showToast(`${doneMsg} · 하단 배너에서 바로 열 수 있습니다.`);
        if (this.view === 'library' || this.view === 'analytics' || this.view === 'blunders') {
          this.render();
        }
      }
    } catch (err) {
      this.running = false;
      this.progress = null;
      this.batchTargets = [];
      this.batchDoneKeys = new Set();
      this.runError = err instanceof Error ? err.message : String(err);
      this.updateBgReviewBanner();
      if (this.view === 'review') {
        this.render();
      } else {
        this.showToast(`복기 오류: ${this.runError}`);
      }
    } finally {
      if (!finishedCleanly) {
        stopNativeBackgroundTask();
      }
      try {
        await this.screenWakeLock?.release();
      } catch {
        // ignore
      }
      this.screenWakeLock = null;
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
      ? `<div class="pr-model-list is-compact">
            ${this.models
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
      const installed = isCatalogModelInstalled(entry, this.models);
      const isDownloading = this.downloadingId === entry.id;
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
          ${isDownloading ? this.renderDownloadProgressHtml(entry) : ''}
          <div class="pr-catalog-foot">
            <span class="pr-catalog-meta" title="${esc(entry.repo)}">${esc(entry.sizeLabel)}</span>
            <div class="pr-catalog-actions">
              <button
                type="button"
                class="pr-btn pr-btn-sm ${installed ? '' : 'pr-btn-primary'}"
                data-dl-catalog="${esc(entry.id)}"
                ${this.modelBusy ? 'disabled' : ''}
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

    const missingCatalog = OFFICIAL_MODEL_CATALOG.filter(
      (entry) => !isCatalogModelInstalled(entry, this.models),
    );
    const missingTotalBytes = missingCatalog.reduce((sum, entry) => sum + entry.sizeBytes, 0);

    this.root.innerHTML = `
      <section class="pr-card pr-models-card">
        <div class="pr-card-head">
          <h2>공식 모델 바로 받기</h2>
          <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${
              missingCatalog.length > 0 || this.batchDownloadTotal > 0
                ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-dl-all-models" title="${esc(fmtBytes(missingTotalBytes))}" ${this.modelBusy ? 'disabled' : ''}>
                    ${SVG_DOWNLOAD}
                    <span>${
                      this.batchDownloadTotal > 0
                        ? `전부 받는 중 (${Math.min(this.batchDownloadIndex + 1, this.batchDownloadTotal)}/${this.batchDownloadTotal})…`
                        : `전부 받기 (${missingCatalog.length})`
                    }</span>
                  </button>`
                : ''
            }
            <span class="pr-pill">${esc(this.storageInfo.backend)} · ${esc(usageTxt)}</span>
          </div>
        </div>
        <div class="pr-catalog-grid is-compact">${catalogHtml}</div>
        ${this.modelError ? `<div class="pr-error">${esc(this.modelError)}</div>` : ''}
      </section>

      <details class="pr-fold pr-model-upload-fold">
        <summary>직접 파일 올리기 (ZIP · safetensors · pt)</summary>
        <div class="pr-model-upload-body">
          <div class="pr-dropzone" id="pr-model-drop" tabindex="0" role="button">
            <div class="pr-dropzone-icon">${SVG_UPLOAD}</div>
            <div class="pr-dropzone-title">
              ${this.modelBusy && !this.downloadingId ? '모델 저장 중…' : '모델 파일을 끌어다 놓거나 아래 버튼으로 선택하세요'}
            </div>
            <div class="pr-dropzone-sub">
              <strong>Epsilon-Prism</strong> · <code>.zip</code> 또는 <code>model.json</code> + <code>weights.bin</code> 폴더<br />
              <strong>Miai</strong> · <code>.safetensors</code> 파일 · <strong>PxR</strong> · <code>.pt</code> 파일
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:10px">
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-prism-zip" ${this.modelBusy ? 'disabled' : ''}>
              Prism ZIP 등록
            </button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-pick-prism-dir" ${this.modelBusy ? 'disabled' : ''}>
              Prism 폴더 등록
            </button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-miai-file" ${this.modelBusy ? 'disabled' : ''}>
              Miai 등록
            </button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-pick-pxr-file" ${this.modelBusy ? 'disabled' : ''}>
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

      <section class="pr-card pr-models-card">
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
    const pxrIn = document.getElementById('pr-input-pxr') as HTMLInputElement | null;

    document.getElementById('pr-pick-prism-zip')?.addEventListener('click', () => prismZipIn?.click());
    document.getElementById('pr-pick-prism-dir')?.addEventListener('click', () => prismDirIn?.click());
    document.getElementById('pr-pick-miai-file')?.addEventListener('click', () => miaiIn?.click());
    document.getElementById('pr-pick-pxr-file')?.addEventListener('click', () => pxrIn?.click());

    pxrIn?.addEventListener('change', () => {
      const files = Array.from(pxrIn.files || []);
      pxrIn.value = '';
      if (files.length) {
        void this.handleModelImport(async () => {
          const out: StoredModelMeta[] = [];
          for (const f of files) out.push(await importPxrModelFile(f));
          return out;
        });
      }
    });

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

    document.getElementById('pr-quick-dl-all')?.addEventListener('click', () => {
      const targetMode = this.parsedPaipu?.mode;
      const suggested = OFFICIAL_MODEL_CATALOG.filter((c) => !targetMode || c.mode === targetMode);
      void this.handleCatalogDownloadAll(suggested);
    });

    document.getElementById('pr-dl-all-models')?.addEventListener('click', () => {
      void this.handleCatalogDownloadAll(OFFICIAL_MODEL_CATALOG);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-model]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delModel;
        if (!id) return;
        const m = this.models.find((x) => x.id === id);
        const ok = await this.confirmDelete(
          '로컬 모델 삭제',
          `${m ? m.label : '선택한'} 모델을 기기 저장소에서 삭제하시겠습니까?\n필요할 때 다시 내려받을 수 있습니다.`,
          '삭제',
        );
        if (!ok) return;
        await deleteStoredModel(id);
        await this.refreshData();
        this.showToast('로컬 모델을 저장소에서 삭제했습니다.');
        this.render();
      });
    });
  }

  private renderDownloadProgressHtml(entry: CatalogModelEntry): string {
    const total = this.downloadTotal || entry.sizeBytes || 1;
    const pct =
      this.downloadPhase === 'saving'
        ? 100
        : Math.min(100, Math.round((this.downloadLoaded / total) * 100));
    const stageLbl =
      this.downloadPhase === 'connecting'
        ? '서버 연결 중…'
        : this.downloadPhase === 'saving'
          ? '로컬 저장소에 설치 중…'
          : '다운로드 중';
    const bytesTxt = `${fmtBytes(this.downloadLoaded)} / ${fmtBytes(total)}`;
    return `
      <div class="pr-dl-box" data-dl-box="${esc(entry.id)}">
        <div class="pr-dl-top">
          <span class="pr-dl-stage" data-dl-stage>${esc(stageLbl)}</span>
          <strong class="pr-dl-pct" data-dl-pct>${pct}%</strong>
        </div>
        <div class="pr-dl-track${this.downloadPhase === 'connecting' ? ' is-indet' : ''}" data-dl-track>
          <div class="pr-dl-fill" data-dl-fill style="width:${pct}%"></div>
        </div>
        <div class="pr-dl-bytes" data-dl-bytes>${bytesTxt}</div>
      </div>
    `;
  }

  private updateDownloadProgressDom(entry: CatalogModelEntry): void {
    const total = this.downloadTotal || entry.sizeBytes || 1;
    const pct =
      this.downloadPhase === 'saving'
        ? 100
        : Math.min(100, Math.round((this.downloadLoaded / total) * 100));
    const stageLbl =
      this.downloadPhase === 'connecting'
        ? '서버 연결 중…'
        : this.downloadPhase === 'saving'
          ? '로컬 저장소에 설치 중…'
          : '다운로드 중';
    const bytesTxt = `${fmtBytes(this.downloadLoaded)} / ${fmtBytes(total)}`;

    const box = document.querySelector<HTMLElement>(`[data-dl-box="${entry.id}"]`);
    if (!box) {
      if (this.view === 'models' || this.view === 'review') this.render();
      return;
    }
    const stageEl = box.querySelector('[data-dl-stage]');
    const pctEl = box.querySelector('[data-dl-pct]');
    const trackEl = box.querySelector('[data-dl-track]');
    const fillEl = box.querySelector<HTMLElement>('[data-dl-fill]');
    const bytesEl = box.querySelector('[data-dl-bytes]');
    if (stageEl) stageEl.textContent = translateText(stageLbl, this.lang);
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (trackEl) trackEl.classList.toggle('is-indet', this.downloadPhase === 'connecting');
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (bytesEl) bytesEl.textContent = bytesTxt;

    document.querySelectorAll<HTMLElement>(`[data-dl-btn-lbl="${entry.id}"]`).forEach((lbl) => {
      lbl.textContent = translateText(this.downloadPhase === 'saving' ? '설치 중…' : `받는 중 ${pct}%`, this.lang);
    });
  }

  private async handleCatalogDownload(entry: CatalogModelEntry): Promise<void> {
    if (this.modelBusy) return;
    this.modelBusy = true;
    this.downloadingId = entry.id;
    this.downloadLoaded = 0;
    this.downloadTotal = entry.sizeBytes;
    this.downloadPhase = 'connecting';
    this.modelError = '';
    this.render();
    let lastPaint = 0;
    try {
      const added = await downloadCatalogModelToVault(entry, (p) => {
        this.downloadLoaded = p.loaded;
        this.downloadTotal = p.total;
        if (p.phase) this.downloadPhase = p.phase;
        const now = performance.now();
        if (p.phase === 'saving' || p.loaded >= p.total || now - lastPaint > 50) {
          lastPaint = now;
          this.updateDownloadProgressDom(entry);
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

  private async handleCatalogDownloadAll(entries: readonly CatalogModelEntry[]): Promise<void> {
    if (this.modelBusy) return;
    const queue = entries.filter((entry) => !isCatalogModelInstalled(entry, this.models));
    if (queue.length === 0) {
      this.showToast('모든 공식 모델이 이미 설치되어 있습니다.');
      return;
    }

    this.modelBusy = true;
    this.modelError = '';
    this.batchDownloadTotal = queue.length;
    this.batchDownloadIndex = 0;

    let okCount = 0;
    const failedNames: string[] = [];

    for (let i = 0; i < queue.length; i++) {
      const entry = queue[i];
      this.batchDownloadIndex = i;
      this.downloadingId = entry.id;
      this.downloadLoaded = 0;
      this.downloadTotal = entry.sizeBytes;
      this.downloadPhase = 'connecting';
      this.render();

      let lastPaint = 0;
      try {
        await downloadCatalogModelToVault(entry, (p) => {
          this.downloadLoaded = p.loaded;
          this.downloadTotal = p.total;
          if (p.phase) this.downloadPhase = p.phase;
          const now = performance.now();
          if (p.phase === 'saving' || p.loaded >= p.total || now - lastPaint > 50) {
            lastPaint = now;
            this.updateDownloadProgressDom(entry);
          }
        });
        okCount += 1;
        await this.refreshData();
      } catch (err) {
        failedNames.push(entry.name);
        this.modelError = err instanceof Error ? err.message : String(err);
      }
    }

    this.modelBusy = false;
    this.downloadingId = '';
    this.batchDownloadTotal = 0;
    this.batchDownloadIndex = 0;
    await this.refreshData();

    if (failedNames.length === 0) {
      this.showToast(`공식 모델 ${okCount}개 모두 설치 완료`);
    } else if (okCount > 0) {
      this.showToast(`${okCount}개 설치 완료 · ${failedNames.length}개 실패`);
    } else {
      this.showToast(this.modelError || '모델 다운로드에 실패했습니다.');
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
  // View 3: IndexedDB Local Review Library (Gokujan-style Filters & Stats)
  // =========================================================================

  private renderLibrary(): void {
    const dash = computeLibraryDashboard(this.enrichedRows, this.libFilter, this.userNicknames);
    const modelsPerPaipu = new Map<string, number>();
    for (const item of this.library) {
      modelsPerPaipu.set(item.paipu_id, (modelsPerPaipu.get(item.paipu_id) ?? 0) + 1);
    }

    this.root.innerHTML = renderLibraryViewHtml({
      dashboard: dash,
      filter: this.libFilter,
      playStyleMode: this.libPlayStyleMode,
      hasNicknames: this.userNicknames.length > 0,
      modelsPerPaipu,
      primaryModels: { '4p': this.primaryModel4p, '3p': this.primaryModel3p },
      modelOrderByMode: { '4p': this.libModelOrder4p, '3p': this.libModelOrder3p },
      cloudLoggedIn: Boolean(this.cloudUser),
      cloudSyncing: this.cloudSyncing,
      filtersOpen: this.libFiltersOpen,
    });

    document.getElementById('pr-lib-sync-now')?.addEventListener('click', () => {
      void this.runCloudSync(true);
    });

    document.getElementById('pr-lib-toggle-filters')?.addEventListener('click', () => {
      this.libFiltersOpen = !this.libFiltersOpen;
      this.render();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-toggle-hist-detail]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const card = btn.closest('.pr-hist-card');
        if (!card) return;
        const open = card.classList.toggle('is-detail-open');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.textContent = open ? '▴' : '▾';
      });
    });

    const syncHistChipsFades = () => {
      document.querySelectorAll<HTMLElement>('[data-hist-chips-scroll]').forEach((el) => {
        const wrap = el.closest('.pr-hist-chips-wrap');
        if (!wrap) return;
        const hasMore = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
        wrap.classList.toggle('has-more-right', hasMore);
      });
    };
    document.querySelectorAll<HTMLElement>('[data-hist-chips-scroll]').forEach((el) => {
      el.addEventListener('scroll', syncHistChipsFades, { passive: true });
    });
    window.requestAnimationFrame(syncHistChipsFades);

    document.getElementById('pr-lib-goto-analytics')?.addEventListener('click', () => {
      if (this.libFilter.mode !== 'all') this.anMode = this.libFilter.mode;
      if (this.libFilter.modelVersion !== 'all') this.anModelVersion = this.libFilter.modelVersion;
      this.anPlatform = this.libFilter.platform;
      this.anMonth = this.libFilter.month;
      this.anDateFrom = this.libFilter.dateFrom;
      this.anDateTo = this.libFilter.dateTo;
      this.anRoundLength = this.libFilter.roundLength;
      this.anOnlyMine = this.libFilter.onlyMine;
      this.switchView('analytics');
    });

    document.getElementById('pr-lib-month')?.addEventListener('change', (ev) => {
      this.libFilter.month = (ev.target as HTMLSelectElement).value || '';
      if (this.libFilter.month) {
        this.libFilter.dateFrom = '';
        this.libFilter.dateTo = '';
      }
      this.render();
    });
    document.getElementById('pr-lib-from')?.addEventListener('change', (ev) => {
      this.libFilter.dateFrom = (ev.target as HTMLInputElement).value || '';
      if (this.libFilter.dateFrom) this.libFilter.month = '';
      this.render();
    });
    document.getElementById('pr-lib-to')?.addEventListener('change', (ev) => {
      this.libFilter.dateTo = (ev.target as HTMLInputElement).value || '';
      if (this.libFilter.dateTo) this.libFilter.month = '';
      this.render();
    });
    document.getElementById('pr-lib-model')?.addEventListener('change', (ev) => {
      this.libFilter.modelVersion = (ev.target as HTMLSelectElement).value || 'all';
      this.render();
    });
    document.getElementById('pr-lib-sort')?.addEventListener('change', (ev) => {
      this.libFilter.sort = ((ev.target as HTMLSelectElement).value as LibrarySortKey) || 'recent';
      this.render();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-lib-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = (btn.dataset.libMode as 'all' | '4p' | '3p') || 'all';
        this.libFilter.mode = nextMode;
        if (nextMode !== 'all') this.libPlayStyleMode = nextMode;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-lib-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.libPlatform as PlatformId;
        this.libFilter.platform = this.libFilter.platform === p ? 'all' : p;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-lib-len]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const len = btn.dataset.libLen as 'east' | 'hanchan';
        this.libFilter.roundLength = this.libFilter.roundLength === len ? 'all' : len;
        this.render();
      });
    });

    document.getElementById('pr-lib-only-mine')?.addEventListener('click', () => {
      this.setGlobalStatsOnlyMine(!this.libFilter.onlyMine);
      this.render();
    });

    const searchInput = document.getElementById('pr-lib-search') as HTMLInputElement | null;
    searchInput?.addEventListener('input', () => {
      this.libFilter.query = searchInput.value;
    });
    searchInput?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        this.libFilter.query = searchInput.value;
        this.render();
      }
    });
    searchInput?.addEventListener('change', () => {
      this.libFilter.query = searchInput.value;
      this.render();
    });

    document.getElementById('pr-lib-reset-filters')?.addEventListener('click', () => {
      this.libFilter = {
        mode: 'all',
        modelVersion: 'all',
        platform: 'all',
        month: '',
        dateFrom: '',
        dateTo: '',
        roundLength: 'all',
        onlyMine: false,
        query: '',
        sort: 'recent',
      };
      this.render();
    });

    document.querySelectorAll<HTMLTableRowElement>('[data-lib-pick-model]').forEach((row) => {
      row.addEventListener('click', () => {
        const mv = row.dataset.libPickModel || 'all';
        const md = (row.dataset.libPickMode as '4p' | '3p') || 'all';
        this.libFilter.modelVersion = this.libFilter.modelVersion === mv ? 'all' : mv;
        if (this.libFilter.modelVersion !== 'all') this.libFilter.mode = md;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-lib-ps-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.libPlayStyleMode = (btn.dataset.libPsMode as GameMode) || '4p';
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-drill-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mv = btn.dataset.drillModel || 'all';
        const md = (btn.dataset.drillMode as '4p' | '3p') || 'all';
        const cat = (btn.dataset.drillCat as QuizCategoryFilter) || 'all';
        this.quizActivePreset = 'custom';
        this.quizSource = this.libFilter.onlyMine && this.userNicknames.length > 0 ? 'mine' : 'all';
        this.blunderModeFilter = md;
        this.quizModelFilter = mv;
        this.quizPaipuFilter = 'all';
        this.quizSevFilter = 'bad';
        this.quizCatFilter = cat;
        this.quizSitFilter = 'all';
        this.quizTurnFilter = 'all';
        this.quizSort = 'random';
        this.quizDeck = this.filteredQuizDeck();
        this.quizIdx = 0;
        this.quizStage = 'playing';
        this.view = 'quiz';
        this.updateNavBadges();
        void this.renderQuiz();
      });
    });

    document.querySelectorAll<HTMLInputElement>('[data-lib-toggle-stat]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const raw = chk.dataset.libToggleStat;
        if (!raw) return;
        const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
        for (const id of ids) {
          if (chk.checked) this.excludedStatsIds.delete(id);
          else this.excludedStatsIds.add(id);
        }
        this.persistExcludedStatsIds();
        this.render();
      });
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
        const seatAttr = btn.dataset.openSeat;
        const seat = seatAttr !== undefined ? Number(seatAttr) : (rec.focus_seat ?? 0);
        await this.openReviewInViewer(rec.payload, Number.isFinite(seat) ? seat : 0);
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
        const ok = await this.confirmDelete(
          '복기 기록 삭제',
          '이 복기 기록을 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.',
          '삭제',
        );
        if (!ok) return;
        await deleteLibraryReview(id);
        this.excludedStatsIds.delete(id);
        this.persistExcludedStatsIds();
        await this.refreshData();
        this.showToast('복기 기록을 삭제했습니다.');
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-rev-group]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const raw = btn.dataset.delRevGroup;
        if (!raw) return;
        const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) return;
        const ok = await this.confirmDelete(
          '복기 기록 전체 삭제',
          `이 대국의 복기 기록 ${ids.length}건을 모두 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.`,
          `${ids.length}건 삭제`,
        );
        if (!ok) return;
        for (const id of ids) {
          await deleteLibraryReview(id);
          this.excludedStatsIds.delete(id);
        }
        this.persistExcludedStatsIds();
        await this.refreshData();
        this.showToast(`복기 기록 ${ids.length}건을 삭제했습니다.`);
        this.render();
      });
    });
  }

  // =========================================================================
  // View 3.5: holo-tracker-style AI Analytics Page (AI 분석)
  // =========================================================================

  private renderAnalytics(): void {
    const modeDash = computeLibraryDashboard(
      this.enrichedRows,
      {
        mode: this.anMode,
        modelVersion: 'all',
        platform: 'all',
        month: '',
        dateFrom: '',
        dateTo: '',
        roundLength: 'all',
        onlyMine: this.anOnlyMine,
        query: '',
        sort: 'recent',
      },
      this.userNicknames,
    );

    const data = computeAiAnalytics(this.enrichedRows, {
      mode: this.anMode,
      modelVersion: this.anModelVersion,
      compareModelA: this.anCompareA || undefined,
      compareModelB: this.anCompareB || undefined,
      platform: this.anPlatform,
      month: this.anMonth,
      dateFrom: this.anDateFrom,
      dateTo: this.anDateTo,
      roundLength: this.anRoundLength,
      onlyMine: this.anOnlyMine,
      userNicknames: this.userNicknames,
    });

    if (!this.anModelVersion && data.modelVersion) {
      this.anModelVersion = data.modelVersion;
    }
    if (this.anCompareActive && !data.comparison) {
      this.anCompareActive = false;
    }

    const modePlatCounts: Record<PlatformId, number> = {
      majsoul: 0,
      tenhou: 0,
      riichicity: 0,
      holojong: 0,
      local: 0,
    };
    const modeMonthMap = new Map<string, number>();
    for (const r of this.enrichedRows) {
      if (r.excluded || r.mode !== this.anMode) continue;
      if (this.anOnlyMine && this.userNicknames.length > 0 && !matchesUserNickname(r.seatName, this.userNicknames, r.platform, this.userNicknameEntries)) {
        continue;
      }
      modePlatCounts[r.platform] += 1;
      modeMonthMap.set(r.monthKey, (modeMonthMap.get(r.monthKey) || 0) + 1);
    }
    const modeMonths = Array.from(modeMonthMap.entries())
      .map(([month, count]) => ({ month, count }))
      .sort((a, b) => b.month.localeCompare(a.month));

    const paipuModelCounts = new Map<string, number>();
    for (const r of this.allRecords) {
      paipuModelCounts.set(r.paipu_id, (paipuModelCounts.get(r.paipu_id) || 0) + 1);
    }

    const overviewDash = computeLibraryDashboard(
      this.enrichedRows,
      {
        mode: 'all',
        modelVersion: 'all',
        platform: this.anPlatform,
        month: this.anMonth,
        dateFrom: this.anDateFrom,
        dateTo: this.anDateTo,
        roundLength: this.anRoundLength,
        onlyMine: this.anOnlyMine,
        query: '',
        sort: 'recent',
      },
      this.userNicknames,
    );

    this.root.innerHTML = renderAnalyticsViewHtml({
      data,
      mode: this.anMode,
      compareActive: this.anCompareActive,
      platform: this.anPlatform,
      month: this.anMonth,
      dateFrom: this.anDateFrom,
      dateTo: this.anDateTo,
      roundLength: this.anRoundLength,
      onlyMine: this.anOnlyMine,
      hasNicknames: this.userNicknames.length > 0,
      availableMonths: modeMonths.length ? modeMonths : modeDash.availableMonths,
      platformCounts: modePlatCounts,
      trendWindow: this.anTrendWindow,
      bdSortKey: this.anBdSortKey,
      bdSortDir: this.anBdSortDir,
      divTab: this.anDivTab,
      paipuModelCounts,
      overviewDash,
      filtersOpen: this.anFiltersOpen,
    });

    document.getElementById('pr-an-toggle-filters')?.addEventListener('click', () => {
      this.anFiltersOpen = !this.anFiltersOpen;
      this.renderAnalytics();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-toggle-hist-detail]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const card = btn.closest('.pr-hist-card');
        if (!card) return;
        const open = card.classList.toggle('is-detail-open');
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        btn.textContent = open ? '▴' : '▾';
      });
    });

    const syncHistChipsFades = () => {
      document.querySelectorAll<HTMLElement>('[data-hist-chips-scroll]').forEach((el) => {
        const wrap = el.closest('.pr-hist-chips-wrap');
        if (!wrap) return;
        const hasMore = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
        wrap.classList.toggle('has-more-right', hasMore);
      });
    };
    document.querySelectorAll<HTMLElement>('[data-hist-chips-scroll]').forEach((el) => {
      el.addEventListener('scroll', syncHistChipsFades, { passive: true });
    });
    window.requestAnimationFrame(syncHistChipsFades);

    document.getElementById('pr-an-export-csv')?.addEventListener('click', () => {
      const csv = buildLibraryCsv(data.rows);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `paipu-review-analytics-${this.anMode}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

    document.querySelectorAll<HTMLButtonElement>('[data-drill-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mv = btn.dataset.drillModel || 'all';
        const md = (btn.dataset.drillMode as '4p' | '3p') || 'all';
        const cat = (btn.dataset.drillCat as QuizCategoryFilter) || 'all';
        this.quizActivePreset = 'custom';
        this.quizSource = this.anOnlyMine && this.userNicknames.length > 0 ? 'mine' : 'all';
        this.blunderModeFilter = md;
        this.quizModelFilter = mv;
        this.quizPaipuFilter = 'all';
        this.quizSevFilter = 'bad';
        this.quizCatFilter = cat;
        this.quizSitFilter = 'all';
        this.quizTurnFilter = 'all';
        this.quizSort = 'random';
        this.quizDeck = this.filteredQuizDeck();
        this.quizIdx = 0;
        this.quizStage = 'playing';
        this.view = 'quiz';
        this.updateNavBadges();
        void this.renderQuiz();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = (btn.dataset.anMode as GameMode) || '4p';
        if (next === this.anMode) return;
        this.anMode = next;
        this.anModelVersion = '';
        this.anCompareActive = false;
        this.anCompareA = '';
        this.anCompareB = '';
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-model]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.anModel || '';
        if (val === '__compare__') {
          this.anCompareActive = true;
        } else {
          this.anCompareActive = false;
          this.anModelVersion = val;
        }
        this.render();
      });
    });

    document.getElementById('pr-an-cmp-a')?.addEventListener('change', (ev) => {
      this.anCompareA = (ev.target as HTMLSelectElement).value || '';
      this.render();
    });
    document.getElementById('pr-an-cmp-b')?.addEventListener('change', (ev) => {
      this.anCompareB = (ev.target as HTMLSelectElement).value || '';
      this.render();
    });

    document.getElementById('pr-an-month')?.addEventListener('change', (ev) => {
      this.anMonth = (ev.target as HTMLSelectElement).value || '';
      if (this.anMonth) {
        this.anDateFrom = '';
        this.anDateTo = '';
      }
      this.render();
    });
    document.getElementById('pr-an-from')?.addEventListener('change', (ev) => {
      this.anDateFrom = (ev.target as HTMLInputElement).value || '';
      if (this.anDateFrom) this.anMonth = '';
      this.render();
    });
    document.getElementById('pr-an-to')?.addEventListener('change', (ev) => {
      this.anDateTo = (ev.target as HTMLInputElement).value || '';
      if (this.anDateTo) this.anMonth = '';
      this.render();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = btn.dataset.anPlatform as PlatformId;
        this.anPlatform = this.anPlatform === p ? 'all' : p;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-len]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const len = btn.dataset.anLen as 'east' | 'hanchan';
        this.anRoundLength = this.anRoundLength === len ? 'all' : len;
        this.render();
      });
    });

    document.getElementById('pr-an-only-mine')?.addEventListener('click', () => {
      this.setGlobalStatsOnlyMine(!this.anOnlyMine);
      this.render();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-trend-win]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.anTrendWindow = Number(btn.dataset.anTrendWin || 0);
        this.render();
      });
    });

    document.querySelectorAll<HTMLTableCellElement>('[data-an-bd-sort]').forEach((th) => {
      th.addEventListener('click', () => {
        const k = th.dataset.anBdSort || 'default';
        if (k === 'default') {
          this.anBdSortKey = 'default';
        } else if (this.anBdSortKey === k) {
          this.anBdSortDir = this.anBdSortDir === 'desc' ? 'asc' : 'desc';
        } else {
          this.anBdSortKey = k;
          this.anBdSortDir = 'desc';
        }
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-div-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.anDivTab = (btn.dataset.anDivTab as 'confident' | 'risky') || 'confident';
        this.render();
      });
    });

    document.querySelectorAll<HTMLElement>('[data-an-open-rev]').forEach((el) => {
      el.addEventListener('click', async () => {
        const id = el.dataset.anOpenRev;
        if (!id) return;
        const rec = await loadLibraryReview(id);
        if (!rec) return;
        const seat = Number(el.dataset.anOpenSeat ?? rec.focus_seat ?? 0);
        await this.openReviewInViewer(rec.payload, Number.isFinite(seat) ? seat : 0);
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-jump-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.anJumpRev;
        if (!id) return;
        const rec = await loadLibraryReview(id);
        if (!rec) return;
        const seat = Number(btn.dataset.anJumpSeat ?? rec.focus_seat ?? 0);
        const roundIdx = Number(btn.dataset.anJumpR ?? 0);
        const stepIdx = Number(btn.dataset.anJumpS ?? 0);
        await this.openReviewInViewer(rec.payload, seat, { roundIdx, stepIdx });
      });
    });

    // Detailed game cards in AI Analytics (same actions as Review Library)
    document.querySelectorAll<HTMLButtonElement>('[data-open-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.openRev;
        if (!id) return;
        const rec = await loadLibraryReview(id);
        if (!rec) return;
        const seatAttr = btn.dataset.openSeat;
        const seat = seatAttr !== undefined && seatAttr !== '' ? Number(seatAttr) : (rec.focus_seat ?? 0);
        await this.openReviewInViewer(rec.payload, Number.isFinite(seat) ? seat : 0);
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
        const ok = await this.confirmDelete(
          '복기 기록 삭제',
          '이 복기 기록을 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.',
          '삭제',
        );
        if (!ok) return;
        await deleteLibraryReview(id);
        this.excludedStatsIds.delete(id);
        this.persistExcludedStatsIds();
        await this.refreshData();
        this.showToast('복기 기록을 삭제했습니다.');
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-rev-group]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const raw = btn.dataset.delRevGroup;
        if (!raw) return;
        const ids = raw.split(',').map((s) => s.trim()).filter(Boolean);
        if (!ids.length) return;
        const ok = await this.confirmDelete(
          '복기 기록 전체 삭제',
          `이 대국의 복기 기록 ${ids.length}건을 모두 삭제하시겠습니까?\n삭제 후에는 되돌릴 수 없으며 동기화된 기기에서도 함께 제거됩니다.`,
          `${ids.length}건 삭제`,
        );
        if (!ok) return;
        for (const id of ids) {
          await deleteLibraryReview(id);
          this.excludedStatsIds.delete(id);
        }
        this.persistExcludedStatsIds();
        await this.refreshData();
        this.showToast(`복기 기록 ${ids.length}건을 삭제했습니다.`);
        this.render();
      });
    });

    document.querySelectorAll<HTMLInputElement>('[data-excl-rev]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.exclRev;
        if (!id) return;
        if (chk.checked) this.excludedStatsIds.delete(id);
        else this.excludedStatsIds.add(id);
        this.persistExcludedStatsIds();
        this.render();
      });
    });
  }

  // =========================================================================
  // View 4: Blunder Collection (악수 모음) + Multi-Nickname Manager
  // =========================================================================

  private readLocalBookmarks(): Array<{
    id: string;
    scope: string;
    paipu_id: string;
    mode: string;
    seat_id: number;
    round_idx: number;
    step_idx: number;
    title: string;
    snapshot?: {
      model_version?: string;
      actual?: string;
      best?: string;
      severity?: string;
      hand?: string[];
      drawn?: string | null;
    };
    created_at?: number;
  }> {
    try {
      const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        return arr.filter((bm) => bm && bm.scope !== 'game' && bm.paipu_id);
      }
    } catch {
      // ignore
    }
    return [];
  }

  private removeLocalBookmarkById(id: string): void {
    try {
      const raw = localStorage.getItem('holo_tracker_local_bookmarks_v1');
      const arr = raw ? JSON.parse(raw) : [];
      if (Array.isArray(arr)) {
        const next = arr.filter((bm) => bm && bm.id !== id);
        localStorage.setItem('holo_tracker_local_bookmarks_v1', JSON.stringify(next));
      }
    } catch {
      // ignore
    }
  }

  private renderBlunders(): void {
    const items = this.filteredBlunders();
    const bookmarks = this.readLocalBookmarks();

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

    const bookmarksCardsHtml = bookmarks.length
      ? `
        <div class="pr-blunder-list">
          ${bookmarks
            .map((bm) => {
              const snap = bm.snapshot || {};
              const rawHand = Array.isArray(snap.hand) ? snap.hand : [];
              const drawn = snap.drawn ?? null;
              const mainHand = [...rawHand];
              if (drawn) {
                const di = mainHand.lastIndexOf(drawn);
                if (di >= 0 && mainHand.length % 3 === 2) mainHand.splice(di, 1);
              }
              const handHtml =
                mainHand
                  .map((t) => `<img class="pr-mini-tile" src="${tileSvgPath(t)}" alt="${esc(t)}" />`)
                  .join('') +
                (drawn
                  ? `<img class="pr-mini-tile is-drawn" src="${tileSvgPath(drawn)}" alt="${esc(drawn)}" />`
                  : '');
              const sev = (snap.severity || 'bad') as BlunderEntry['severity'];
              const bmKey = `${bm.paipu_id}:${bm.round_idx}:${bm.step_idx}:${bm.seat_id}`;
              return `
                <article class="pr-blunder-card">
                  <div class="pr-blunder-top">
                    <div class="pr-blunder-badges">
                      <span class="pr-pill is-installed">★ 북마크</span>
                      <span class="pr-pill is-${bm.mode === '3p' ? '3p' : '4p'}">${String(bm.mode || '4p').toUpperCase()}</span>
                      ${snap.model_version ? `<span class="pr-pill">${esc(snap.model_version)}</span>` : ''}
                      ${snap.severity ? `<span class="pr-sev-pill is-${esc(sev)}">${sev === 'match' ? '일치' : sev === 'minor' ? '부정확' : sevLabel(sev, false)}</span>` : ''}
                    </div>
                  </div>
                  <div class="pr-blunder-meta">
                    <strong>${esc(bm.title || bm.paipu_id)}</strong>
                  </div>
                  ${handHtml ? `<div class="pr-mini-hand">${handHtml}</div>` : ''}
                  ${
                    snap.actual && snap.best
                      ? `
                    <div class="pr-blunder-compare">
                      <span class="pr-move-box is-actual">
                        <span class="pr-muted">실제</span>
                        ${renderActionChip(snap.actual)}
                      </span>
                      <span class="pr-muted">→</span>
                      <span class="pr-move-box is-best">
                        <span class="pr-muted">AI 최선</span>
                        ${renderActionChip(snap.best)}
                      </span>
                    </div>
                  `
                      : ''
                  }
                  <div class="pr-blunder-actions">
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-jump-bm-paipu="${esc(bm.paipu_id)}" data-jump-bm-model="${esc(snap.model_version || '')}" data-jump-bm-seat="${bm.seat_id}" data-jump-bm-r="${bm.round_idx}" data-jump-bm-s="${bm.step_idx}">해당 국면 열기</button>
                    <button type="button" class="pr-btn pr-btn-sm" data-quiz-bm-key="${esc(bmKey)}">퀴즈</button>
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-del-bm="${esc(bm.id)}">해제</button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `
      : `<div class="pr-empty">저장된 북마크가 없습니다.<br/>복기 화면에서 <strong>★ 북마크</strong> (단축키 M)를 눌러 중요한 국면을 저장해 보세요.</div>`;

    this.root.innerHTML = `
      <section class="pr-card">
        <div class="pr-card-head">
          <div class="seg" role="tablist" aria-label="악수 / 북마크 전환">
            <button type="button" class="seg-btn ${this.blunderTab === 'blunders' ? 'active' : ''}" data-bl-tab="blunders">악수 모음 (${items.length})</button>
            <button type="button" class="seg-btn ${this.blunderTab === 'bookmarks' ? 'active' : ''}" data-bl-tab="bookmarks">★ 북마크 (${bookmarks.length})</button>
          </div>
          ${
            this.blunderTab === 'bookmarks'
              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-start-bm-quiz" ${bookmarks.length === 0 ? 'disabled' : ''}>북마크 퀴즈 풀기 →</button>`
              : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-start-filtered-quiz" ${items.length === 0 ? 'disabled' : ''}>이 조건으로 퀴즈 풀기 →</button>`
          }
        </div>

        ${
          this.blunderTab === 'bookmarks'
            ? bookmarksCardsHtml
            : `
        <div class="pr-filter-bar">
          <div class="pr-filter-group">
            ${
              this.userNicknames.length > 0
                ? `
              <div class="seg" role="tablist">
                <button type="button" class="seg-btn ${this.blunderOnlyMine ? 'active' : ''}" data-bl-mine="1">내 패보만</button>
                <button type="button" class="seg-btn ${!this.blunderOnlyMine ? 'active' : ''}" data-bl-mine="0">전체 패보</button>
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
        `
        }
      </section>
    `;

    document.querySelectorAll<HTMLButtonElement>('[data-bl-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.blunderTab = (btn.dataset.blTab as 'blunders' | 'bookmarks') || 'blunders';
        this.render();
      });
    });

    document.getElementById('pr-start-bm-quiz')?.addEventListener('click', () => {
      this.quizSource = 'bookmarks';
      this.quizSevFilter = 'any';
      this.quizCatFilter = 'all';
      this.quizSitFilter = 'all';
      this.quizTurnFilter = 'all';
      this.quizSort = 'recent';
      this.quizActivePreset = 'bookmarks';
      this.quizDeck = this.filteredQuizDeck();
      this.quizIdx = 0;
      this.quizStage = 'playing';
      this.view = 'quiz';
      this.updateNavBadges();
      void this.renderQuiz();
    });

    document.querySelectorAll<HTMLButtonElement>('[data-jump-bm-paipu]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pid = btn.dataset.jumpBmPaipu || '';
        const mv = (btn.dataset.jumpBmModel || '').toLowerCase();
        const seat = Number(btn.dataset.jumpBmSeat || 0);
        const roundIdx = Number(btn.dataset.jumpBmR || 0);
        const stepIdx = Number(btn.dataset.jumpBmS || 0);
        const cands = this.allRecords.filter((r) => r.paipu_id === pid);
        const rec = (mv ? cands.find((r) => r.model_version.toLowerCase() === mv) : undefined) || cands[0];
        if (!rec) {
          this.showToast('해당 복기 기록이 삭제되었거나 찾을 수 없습니다.');
          return;
        }
        await this.openReviewInViewer(rec.payload, seat, { roundIdx, stepIdx });
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-quiz-bm-key]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.quizBmKey || '';
        this.quizSource = 'bookmarks';
        this.quizSevFilter = 'any';
        this.quizCatFilter = 'all';
        this.quizSitFilter = 'all';
        this.quizTurnFilter = 'all';
        this.quizSort = 'recent';
        this.quizActivePreset = 'bookmarks';
        this.quizDeck = this.filteredQuizDeck();
        const idx = this.quizDeck.findIndex((q) => q.key === key);
        this.quizIdx = idx >= 0 ? idx : 0;
        this.quizStage = 'playing';
        this.view = 'quiz';
        this.updateNavBadges();
        void this.renderQuiz();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-del-bm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.delBm || '';
        if (!id) return;
        const ok = await this.confirmDelete(
          '북마크 해제',
          '이 북마크와 메모를 삭제하시겠습니까?',
          '해제',
        );
        if (!ok) return;
        this.removeLocalBookmarkById(id);
        this.showToast('북마크가 해제되었습니다.');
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
      this.quizSource = this.blunderOnlyMine && this.userNicknames.length > 0 ? 'mine' : 'all';
      this.quizSevFilter =
        this.blunderSevFilter === 'major'
          ? 'major'
          : this.blunderSevFilter === 'consensus'
            ? 'consensus'
            : 'bad';
      this.quizCatFilter = 'all';
      this.quizSitFilter = 'all';
      this.quizTurnFilter = 'all';
      this.quizSort = this.blunderSort === 'loss' ? 'loss' : 'recent';
      this.quizActivePreset = 'custom';
      this.quizDeck = this.filteredQuizDeck();
      this.quizIdx = 0;
      this.quizStage = 'playing';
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
        this.quizStage = 'playing';
        this.view = 'quiz';
        this.updateNavBadges();
        void this.renderQuiz();
      });
    });
  }

  // =========================================================================
  // View 5: Interactive Quiz (holo-tracker Scene Presets & Filters)
  // =========================================================================

  private async renderQuiz(): Promise<void> {
    const basePool = this.allQuizMoments;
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

    // holo-tracker Quick Start Scene Presets
    const baseSource = this.quizSource === 'bookmarks' ? (this.userNicknames.length > 0 ? 'mine' : 'all') : this.quizSource;
    const countFor = (ov: Parameters<PaipuReviewApp['filteredQuizDeck']>[0]) =>
      this.filteredQuizDeck({
        source: baseSource,
        mode: this.blunderModeFilter,
        modelVersion: 'all',
        paipuId: 'all',
        turnStage: 'all',
        category: 'all',
        situation: 'all',
        severity: 'bad',
        sort: 'recent',
        ...ov,
      }).length;

    const smartSceneSev = (ov: Parameters<PaipuReviewApp['filteredQuizDeck']>[0]): QuizSeverityFilter =>
      countFor({ ...ov, severity: 'bad' }) > 0 ? 'bad' : 'any';

    const presets: {
      id: string;
      label: string;
      desc: string;
      count: number;
      tone?: string;
      apply: () => void;
    }[] = [
      {
        id: 'random',
        label: '랜덤 악수',
        desc: '모든 악수 무작위',
        count: countFor({ severity: 'bad' }),
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = 'bad';
          this.quizCatFilter = 'all';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'major',
        label: '대악수 챌린지',
        desc: '큰 손실 집중',
        count: countFor({ severity: 'major' }),
        tone: 'is-warn',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = 'major';
          this.quizCatFilter = 'all';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'loss';
        },
      },
      {
        id: 'call',
        label: '울기 · 후로',
        desc: '치 · 퐁 · 깡 판단',
        count: countFor({ category: 'call', severity: smartSceneSev({ category: 'call' }) }),
        tone: 'is-call',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ category: 'call' });
          this.quizCatFilter = 'call';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'riichi',
        label: '리치 판단',
        desc: '리치 가능 국면',
        count: countFor({ category: 'riichi', severity: smartSceneSev({ category: 'riichi' }) }),
        tone: 'is-riichi',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ category: 'riichi' });
          this.quizCatFilter = 'riichi';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'riichi_keep',
        label: '리치 · 다마 · 대기',
        desc: '멘젠 텐파이 선택',
        count: countFor({ category: 'riichi_keep', severity: smartSceneSev({ category: 'riichi_keep' }) }),
        tone: 'is-riichi',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ category: 'riichi_keep' });
          this.quizCatFilter = 'riichi_keep';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'defense',
        label: '리치 대응 · 방총',
        desc: '피리치시 수비',
        count: countFor({ situation: 'defense', severity: smartSceneSev({ situation: 'defense' }) }),
        tone: 'is-def',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ situation: 'defense' });
          this.quizCatFilter = 'all';
          this.quizSitFilter = 'defense';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'all_last',
        label: '오라스 승부처',
        desc: '최종국 조건 판단',
        count: countFor({ situation: 'all_last', severity: smartSceneSev({ situation: 'all_last' }) }),
        tone: 'is-warn',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ situation: 'all_last' });
          this.quizCatFilter = 'all';
          this.quizSitFilter = 'all_last';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'bookmarks',
        label: '북마크 문제',
        desc: '저장한 국면 복습',
        count: countFor({ source: 'bookmarks', severity: 'any' }),
        tone: 'is-bm',
        apply: () => {
          this.quizSource = 'bookmarks';
          this.quizSevFilter = 'any';
          this.quizCatFilter = 'all';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'recent';
        },
      },
    ];

    const sevLabels: Record<QuizSeverityFilter, string> = {
      any: '전체 장면',
      minor: '부정확+',
      bad: '악수+',
      major: '대악수+',
      consensus: '공통 악수',
    };
    const catLabels: Record<QuizCategoryFilter, string> = {
      all: '전체 유형',
      discard: '타패',
      call: '울기 · 후로',
      riichi: '리치 판단',
      riichi_keep: '리치 · 다마 · 대기',
      agari: '화료',
      kita: '북빼기',
    };
    const sitLabels: Record<QuizSituationFilter, string> = {
      all: '전체 상황',
      facing_riichi: '리치 대응',
      deal_in: '방총',
      defense: '수비 · 방총',
      all_last: '오라스',
    };
    const turnLabels: Record<QuizTurnStageFilter, string> = {
      all: '전체 순',
      early: '초반 ~6순',
      mid: '중반 7~11순',
      late: '종반 12순+',
    };

    const sevPillLabel = (sev: string) =>
      sev === 'critical'
        ? '치명적'
        : sev === 'major'
          ? '대악수'
          : sev === 'bad'
            ? '악수'
            : sev === 'minor'
              ? '부정확'
              : '일치';

    const renderSceneBadges = (q: BlunderEntry) => {
      const tags: string[] = [];
      if (q.isCallScene) tags.push('<span class="pr-scene-pill is-call">울기</span>');
      if (q.isRiichiKeep) tags.push('<span class="pr-scene-pill is-riichi">리치·다마</span>');
      else if (q.hasRiichiOption) tags.push('<span class="pr-scene-pill is-riichi">리치</span>');
      if (q.facingRiichi) tags.push('<span class="pr-scene-pill is-def">피리치시</span>');
      if (q.isAllLast) tags.push('<span class="pr-scene-pill is-al">오라스</span>');
      if (q.ledToDealIn) tags.push('<span class="pr-sev-pill is-critical">방총</span>');
      return tags.join('');
    };

    const QZ_ICONS: Record<string, string> = {
      puzzle: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5h4a2 2 0 1 1 4 0h4a2 2 0 0 1 2 2v4a2 2 0 1 1 0 4v4a2 2 0 0 1-2 2h-4a2 2 0 1 0-4 0H5a2 2 0 0 1-2-2v-4a2 2 0 1 0 0-4V7a2 2 0 0 1 2-2z"/></svg>',
      random: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>',
      major: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>',
      call: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><rect x="1.2" y="12.8" width="9.2" height="6" rx="1.3"/><rect x="11.2" y="5.4" width="5.4" height="13.4" rx="1.3"/><rect x="17.4" y="5.4" width="5.4" height="13.4" rx="1.3"/></svg>',
      riichi: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><polygon points="13 2 4 14 11 14 10 22 20 10 13 10 13 2"/></svg>',
      riichi_keep: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
      defense: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/></svg>',
      all_last: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 17.5L7.5 6.5L11.5 17.5" stroke-width="2.1"/><line x1="4.8" y1="14.2" x2="10.2" y2="14.2" stroke-width="2.1"/><polyline points="14.2 6.5 14.2 17.5 20.5 17.5" stroke-width="2.1"/></svg>',
      bookmarks: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    };

    const QUIZ_SESSION_KEY = 'pr_quiz_session_v1';
    const quizItemKey = (q: BlunderEntry) => `${q.reviewId}|${q.roundIdx}|${q.stepIdx}|${q.seat}`;
    const fmtQuizModel = (mv: string) => {
      const low = String(mv || '').toLowerCase();
      if (low.includes('prism')) return 'Epsilon Prism';
      if (low === 'miai-a' || low === 'miai-3p-a') return 'Miai A';
      if (low === 'miai-b' || low === 'miai-3p-b') return 'Miai B';
      if (low === 'miai-c' || low === 'miai-3p-c') return 'Miai C';
      if (low === 'miai-h') return 'Miai H';
      if (low.startsWith('pxr')) return 'PxR';
      return mv;
    };
    const saveQuizSession = () => {
      if (!this.quizDeck.length) return;
      try {
        localStorage.setItem(
          QUIZ_SESSION_KEY,
          JSON.stringify({
            preset: this.quizActivePreset,
            label: this.quizSessionLabel || '커스텀 퀴즈',
            mode: this.blunderModeFilter,
            keys: this.quizDeck.slice(0, 400).map(quizItemKey),
            idx: this.quizIdx,
            answered: this.quizSessionAnswered,
            correct: this.quizSessionCorrect,
            savedAt: Date.now(),
          }),
        );
      } catch {
        // ignore quota errors
      }
    };
    const clearQuizSession = () => {
      try {
        localStorage.removeItem(QUIZ_SESSION_KEY);
      } catch {
        // ignore
      }
    };
    const loadSavedQuizSession = (): {
      preset: string;
      label: string;
      mode: 'all' | '4p' | '3p';
      deck: BlunderEntry[];
      idx: number;
      answered: number;
      correct: number;
      savedAt: number;
    } | null => {
      try {
        const raw = localStorage.getItem(QUIZ_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as {
          preset?: string;
          label?: string;
          mode?: 'all' | '4p' | '3p';
          keys?: string[];
          idx?: number;
          answered?: number;
          correct?: number;
          savedAt?: number;
        };
        if (!Array.isArray(parsed.keys) || !parsed.keys.length) return null;
        const byKey = new Map<string, BlunderEntry>();
        for (const b of this.allBlunders) byKey.set(quizItemKey(b), b);
        const deck: BlunderEntry[] = [];
        for (const k of parsed.keys) {
          const hit = byKey.get(k);
          if (hit) deck.push(hit);
        }
        if (!deck.length) return null;
        const idx = Math.max(0, Math.min(deck.length - 1, Number(parsed.idx || 0)));
        return {
          preset: parsed.preset || 'custom',
          label: parsed.label || '진행 중이던 퀴즈',
          mode: parsed.mode === '4p' || parsed.mode === '3p' ? parsed.mode : 'all',
          deck,
          idx,
          answered: Number(parsed.answered || 0),
          correct: Number(parsed.correct || 0),
          savedAt: Number(parsed.savedAt || 0),
        };
      } catch {
        return null;
      }
    };

    // ---------------------------------------------------------------------
    // Stage 1: holo-tracker-style Quiz Selection Lobby (Setup Page)
    // ---------------------------------------------------------------------
    if (this.quizStage === 'setup') {
      detachActiveViewer();
      const matchedCount = this.filteredQuizDeck({ sort: 'recent' }).length;
      const savedSession = loadSavedQuizSession();
      const resumeBannerHtml = savedSession
        ? `
          <div class="pr-qz-resume-card">
            <div class="pr-qz-resume-info">
              <div class="pr-qz-resume-top">
                <span class="pr-qz-resume-badge">이어하기</span>
                <strong>${esc(savedSession.label)}</strong>
                ${savedSession.mode !== 'all' ? `<span class="pr-pill is-${savedSession.mode}">${savedSession.mode.toUpperCase()}</span>` : ''}
              </div>
              <div class="pr-qz-resume-meta">
                <span><strong>${savedSession.idx + 1}</strong> / ${savedSession.deck.length}번 문제</span>
                ${
                  savedSession.answered > 0
                    ? `<span>· 세션 정답 ${savedSession.correct}/${savedSession.answered} (${Math.round((savedSession.correct / savedSession.answered) * 100)}%)</span>`
                    : ''
                }
              </div>
            </div>
            <div class="pr-qz-resume-acts">
              <button type="button" class="pr-btn pr-btn-primary pr-btn-sm" id="pr-qz-resume-btn">이어하기 ▶</button>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-resume-clear" title="저장된 진행 기록 삭제">삭제</button>
            </div>
          </div>
        `
        : '';

      this.root.innerHTML = `
        <section class="pr-card pr-qz-lobby">
          <div class="pr-qz-hero">
            <div class="pr-qz-hero-l">
              <div class="pr-qz-hero-title">
                <span class="pr-qz-hero-ico">${QZ_ICONS.puzzle}</span>
                <h2>실전 AI 퀴즈</h2>
              </div>
              <p class="pr-muted">내 복기 기록의 악수·울기·리치·수비·북마크 국면을 골라 한 화면에서 바로 훈련합니다.</p>
            </div>
            <div class="pr-qz-hero-stats">
              <span>정답률 <strong>${acc}</strong></span>
              <span>연속 <strong>${this.quizStats.streak}</strong></span>
              <span>최고 <strong>${this.quizStats.bestStreak}</strong></span>
              ${this.quizStats.answered > 0 ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-qz-reset-stats">초기화</button>` : ''}
            </div>
          </div>

          ${resumeBannerHtml}

          <div class="pr-qz-sec-head">
            <strong class="pr-qz-sec-title">빠른 시작</strong>
            <div class="seg" role="tablist" aria-label="프리셋 모드">
              <button type="button" class="seg-btn ${this.blunderModeFilter === 'all' ? 'active' : ''}" data-qz-mode="all">전체</button>
              <button type="button" class="seg-btn ${this.blunderModeFilter === '4p' ? 'active' : ''}" data-qz-mode="4p">4P</button>
              <button type="button" class="seg-btn ${this.blunderModeFilter === '3p' ? 'active' : ''}" data-qz-mode="3p">3P</button>
            </div>
          </div>

          <div class="pr-quiz-presets pr-qz-lobby-grid" role="group" aria-label="빠른 시작 프리셋">
            ${presets
              .map(
                (p) => `
              <button type="button" class="pr-quiz-preset-btn ${p.tone || ''}" data-qz-preset="${p.id}" ${p.count === 0 ? 'disabled' : ''}>
                <div class="pr-qp-top">
                  <span class="pr-qp-ico">${QZ_ICONS[p.id] || ''}</span>
                  <strong class="pr-qp-title">${esc(p.label)}</strong>
                  <span class="pr-qp-cnt">${p.count}</span>
                </div>
                <span class="pr-qp-desc">${esc(p.desc)}</span>
              </button>
            `,
              )
              .join('')}
          </div>
        </section>

        <section class="pr-card pr-qz-builder">
          <div class="pr-qz-builder-head">
            <div class="pr-qz-builder-head-l">
              <h3>커스텀 출제</h3>
              <span class="pr-pill ${matchedCount > 0 ? 'is-installed' : ''}">조건 일치 ${matchedCount}문제</span>
            </div>
            <button type="button" class="pr-btn pr-btn-primary" id="pr-qz-start-custom" ${matchedCount === 0 ? 'disabled' : ''}>
              퀴즈 시작 ▶
            </button>
          </div>

          <div class="pr-qz-builder-grid">
            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">출처</span>
              <div class="pr-chip-row">
                ${
                  this.userNicknames.length > 0
                    ? `<button type="button" class="pr-chip-btn ${this.quizSource === 'mine' ? 'is-active' : ''}" data-qz-source="mine">내 패보만</button>`
                    : ''
                }
                <button type="button" class="pr-chip-btn ${this.quizSource === 'all' ? 'is-active' : ''}" data-qz-source="all">전체 패보</button>
                <button type="button" class="pr-chip-btn ${this.quizSource === 'bookmarks' ? 'is-active' : ''}" data-qz-source="bookmarks">북마크</button>
              </div>
            </div>

            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">난이도</span>
              <div class="pr-chip-row">
                ${(['any', 'minor', 'bad', 'major', 'consensus'] as const)
                  .map(
                    (k) =>
                      `<button type="button" class="pr-chip-btn ${this.quizSevFilter === k ? 'is-active' : ''}" data-qz-sev="${k}">${sevLabels[k]}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">장면 유형</span>
              <div class="pr-chip-row">
                ${(['all', 'discard', 'call', 'riichi', 'riichi_keep', 'agari', 'kita'] as const)
                  .map(
                    (k) =>
                      `<button type="button" class="pr-chip-btn ${this.quizCatFilter === k ? 'is-active' : ''}" data-qz-cat="${k}">${catLabels[k]}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">국면 상황</span>
              <div class="pr-chip-row">
                ${(['all', 'facing_riichi', 'deal_in', 'defense', 'all_last'] as const)
                  .map(
                    (k) =>
                      `<button type="button" class="pr-chip-btn ${this.quizSitFilter === k ? 'is-active' : ''}" data-qz-sit="${k}">${sitLabels[k]}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">순목</span>
              <div class="pr-chip-row">
                ${(['all', 'early', 'mid', 'late'] as const)
                  .map(
                    (k) =>
                      `<button type="button" class="pr-chip-btn ${this.quizTurnFilter === k ? 'is-active' : ''}" data-qz-turn="${k}">${turnLabels[k]}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            <div class="pr-qz-cell">
              <span class="pr-qz-cell-lbl">정렬 · 모델 · 대국</span>
              <div class="pr-chip-row">
                <select id="pr-qz-sort-sel" class="pr-select pr-select-sm" aria-label="정렬">
                  <option value="random" ${this.quizSort === 'random' ? 'selected' : ''}>랜덤</option>
                  <option value="loss" ${this.quizSort === 'loss' ? 'selected' : ''}>손실 큰 순</option>
                  <option value="recent" ${this.quizSort === 'recent' ? 'selected' : ''}>최신순</option>
                </select>
                ${
                  availableModels.length > 1
                    ? `<select id="pr-qz-model-sel" class="pr-select pr-select-sm" aria-label="모델 필터">
                        <option value="all" ${this.quizModelFilter === 'all' ? 'selected' : ''}>전체 모델</option>
                        ${availableModels.map((mv) => `<option value="${esc(mv)}" ${this.quizModelFilter === mv ? 'selected' : ''}>${esc(fmtQuizModel(mv))}</option>`).join('')}
                      </select>`
                    : ''
                }
                ${
                  availableGames.length > 1
                    ? `<select id="pr-qz-game-sel" class="pr-select pr-select-sm" aria-label="대국 필터">
                        <option value="all" ${this.quizPaipuFilter === 'all' ? 'selected' : ''}>전체 대국 (${availableGames.length})</option>
                        ${availableGames.map((g) => `<option value="${esc(g.paipuId)}" ${this.quizPaipuFilter === g.paipuId ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}
                      </select>`
                    : ''
                }
              </div>
            </div>
          </div>
        </section>

        <div class="pr-play-start-fab pr-qz-start-fab">
          <button
            type="button"
            class="pr-btn pr-btn-primary pr-play-start-fab-btn"
            id="pr-qz-start-fab"
            ${matchedCount === 0 ? 'disabled' : ''}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
            <span>퀴즈 시작${matchedCount > 0 ? ` (${matchedCount})` : ''}</span>
          </button>
        </div>
      `;

      translateDomTree(this.root, this.lang);

      document.getElementById('pr-qz-resume-btn')?.addEventListener('click', () => {
        if (!savedSession) return;
        this.quizActivePreset = savedSession.preset;
        this.quizSessionLabel = savedSession.label;
        this.blunderModeFilter = savedSession.mode;
        this.quizDeck = savedSession.deck;
        this.quizIdx = savedSession.idx;
        this.quizSessionAnswered = savedSession.answered;
        this.quizSessionCorrect = savedSession.correct;
        this.quizStage = 'playing';
        void this.renderQuiz();
      });
      document.getElementById('pr-qz-resume-clear')?.addEventListener('click', () => {
        clearQuizSession();
        this.showToast('저장된 퀴즈 진행 기록을 삭제했습니다.');
        void this.renderQuiz();
      });

      document.getElementById('pr-qz-reset-stats')?.addEventListener('click', () => {
        this.quizStats = resetQuizStats();
        this.showToast('퀴즈 점수를 초기화했습니다.');
        void this.renderQuiz();
      });

      document.querySelectorAll<HTMLButtonElement>('[data-qz-preset]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const p = presets.find((x) => x.id === btn.dataset.qzPreset);
          if (!p) return;
          this.quizActivePreset = p.id;
          this.quizSessionLabel = p.label;
          this.quizSessionAnswered = 0;
          this.quizSessionCorrect = 0;
          this.quizModelFilter = 'all';
          this.quizPaipuFilter = 'all';
          p.apply();
          this.quizDeck = this.filteredQuizDeck();
          this.quizIdx = 0;
          saveQuizSession();
          this.quizStage = 'playing';
          void this.renderQuiz();
        });
      });

      const startCustomQuiz = () => {
        this.quizActivePreset = 'custom';
        this.quizSessionLabel = '커스텀 퀴즈';
        this.quizSessionAnswered = 0;
        this.quizSessionCorrect = 0;
        this.quizDeck = this.filteredQuizDeck();
        this.quizIdx = 0;
        if (!this.quizDeck.length) {
          this.showToast('조건에 맞는 문제가 없습니다.');
          return;
        }
        saveQuizSession();
        this.quizStage = 'playing';
        void this.renderQuiz();
      };
      document.getElementById('pr-qz-start-custom')?.addEventListener('click', startCustomQuiz);
      document.getElementById('pr-qz-start-fab')?.addEventListener('click', startCustomQuiz);

      document.querySelectorAll<HTMLButtonElement>('[data-qz-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.blunderModeFilter = (btn.dataset.qzMode as 'all' | '4p' | '3p') || 'all';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-source]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizSource = (btn.dataset.qzSource as 'all' | 'mine' | 'bookmarks') || 'all';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-sev]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizSevFilter = (btn.dataset.qzSev as QuizSeverityFilter) || 'bad';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizCatFilter = (btn.dataset.qzCat as QuizCategoryFilter) || 'all';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-sit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizSitFilter = (btn.dataset.qzSit as QuizSituationFilter) || 'all';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-turn]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizTurnFilter = (btn.dataset.qzTurn as QuizTurnStageFilter) || 'all';
          void this.renderQuiz();
        });
      });
      document.getElementById('pr-qz-sort-sel')?.addEventListener('change', (ev) => {
        this.quizSort = ((ev.target as HTMLSelectElement).value as 'random' | 'loss' | 'recent') || 'random';
        void this.renderQuiz();
      });
      document.getElementById('pr-qz-model-sel')?.addEventListener('change', (ev) => {
        this.quizModelFilter = (ev.target as HTMLSelectElement).value || 'all';
        void this.renderQuiz();
      });
      document.getElementById('pr-qz-game-sel')?.addEventListener('change', (ev) => {
        this.quizPaipuFilter = (ev.target as HTMLSelectElement).value || 'all';
        void this.renderQuiz();
      });
      return;
    }

    // ---------------------------------------------------------------------
    // Stage 2: Full-Viewport Single-Screen Quiz Play View (no scroll needed)
    // ---------------------------------------------------------------------
    if (total === 0) {
      this.quizStage = 'setup';
      this.showToast('조건에 맞는 문제가 없습니다.');
      void this.renderQuiz();
      return;
    }

    this.quizIdx = ((this.quizIdx % total) + total) % total;
    saveQuizSession();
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
              .slice(0, 120)
              .map(
                (q, idx) => `
              <button type="button" class="pr-quiz-pick-item ${idx === this.quizIdx ? 'is-active' : ''}" data-qz-jump="${idx}">
                <div class="pr-quiz-pick-top">
                  <span class="pr-quiz-pick-no">#${idx + 1}</span>
                  <span class="pr-pill is-${q.mode}">${q.mode.toUpperCase()}</span>
                  <span class="pr-sev-pill is-${q.severity}">${sevPillLabel(q.severity)}</span>
                  ${renderSceneBadges(q)}
                </div>
                <div class="pr-quiz-pick-meta">
                  <strong>${esc(formatRoundLabel(q.roundNo, q.honba))}</strong>
                  <span>${q.turn}순 · ${esc(q.seatName)}</span>
                </div>
                <div class="pr-quiz-pick-sub">${esc(q.sourceName)} · ${esc(fmtQuizModel(q.modelVersion))}</div>
              </button>
            `,
              )
              .join('')}
          </div>
        </div>
      `
      : '';

    this.root.innerHTML = `
      <div class="pr-quiz-play-shell">
        <div class="pr-quiz-hud">
          <div class="pr-quiz-hud-l">
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-back-setup">← <span class="pr-qz-back-full">퀴즈 </span>설정</button>
            <span class="pr-pill is-${item.mode}">${item.mode.toUpperCase()}</span>
            <strong class="pr-qz-hud-idx">${this.quizIdx + 1}/${total}</strong>
            <span class="pr-qz-hud-spot">${esc(formatRoundLabel(item.roundNo, item.honba))} ${item.turn}순 · ${esc(item.seatName)}</span>
            ${renderSceneBadges(item)}
            <span class="pr-qz-hud-score"><span class="pr-qz-score-lbl">정답 </span><strong id="pr-qz-acc">${acc}</strong> · <span class="pr-qz-score-lbl">연속 </span><strong id="pr-qz-streak">${this.quizStats.streak}</strong><span class="pr-qz-streak-suf">연속</span><span class="pr-qz-best-wrap"> · 최고 <strong id="pr-qz-best">${this.quizStats.bestStreak}</strong></span></span>
          </div>
          <div class="pr-row-actions">
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-prev" ${total <= 1 ? 'disabled' : ''}>◀</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-next" ${total <= 1 ? 'disabled' : ''}>▶</button>
            <button type="button" class="pr-btn pr-btn-sm ${this.quizPickerOpen ? 'pr-btn-primary' : ''}" id="pr-qz-toggle-picker">목록<span class="pr-qz-cnt-wrap"> (${total})</span></button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-shuffle">섞기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-qz-open-full">전체 복기</button>
          </div>
        </div>
        ${pickerHtml}
        <div class="pr-viewer-wrap pr-quiz-stage-wrap" id="pr-quiz-mount"></div>
      </div>
    `;

    translateDomTree(this.root, this.lang);

    document.getElementById('pr-qz-back-setup')?.addEventListener('click', () => {
      detachActiveViewer();
      this.quizStage = 'setup';
      this.quizPickerOpen = false;
      void this.renderQuiz();
    });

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
        this.quizSessionAnswered += 1;
        if (isWin) this.quizSessionCorrect += 1;
        saveQuizSession();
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
    opts?: { skipHistory?: boolean },
  ): Promise<void> {
    const prevView = this.view;
    if (prevView === 'play') {
      this.livePlay?.unmount();
    }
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
        pushHistory: !opts?.skipHistory && prevView !== 'viewer',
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
