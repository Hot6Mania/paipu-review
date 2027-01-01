import { removeLocalBookmarkById } from '../storage/bookmarks.ts';
import { normalizeLegacyBookmark, validBookmark } from '../parsers/sanitize.ts';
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
import { summarizeReviewSeats } from '../engines/summary.ts';
import type { GameMode, MjaiEvent, ReviewProgress, ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import {
  checkConvertApiHealth,
  convertPaipuUrlViaApi,
  getSavedConvertApiUrl,
  isLikelyPaipuUrlOrId,
  normalizeApiBase,
  setSavedConvertApiUrl,
} from '../parsers/convertClient.ts';
import {
  extractTenhouInlineJson,
  isTenhouInlineJsonUrl,
  parseMjaiJsonlText,
  recommendedMiaiBotForPaipu,
  recommendedPrismV4StyleForPaipu,
  type ParsedPaipu,
} from '../parsers/mjai.ts';
import { buildRawPaipuReview, isRawPaipuReview } from '../parsers/rawReview.ts';
import {
  Table3DCanvasRenderer,
  compute3DSelfHandLayout,
  getBorderless3DTileUrl,
  isDoraOrRedTile,
  preloadAll3DTileTextures,
  resolve2DTableSurround,
  resolveMatTheme,
  resolveTileBackTheme,
} from '../play/table3dCanvas.ts';
import { getSelectedCustomMatId, listCustomMatImages } from '../storage/customMatLibrary.ts';
import { initAiColors } from '../storage/aiColors.ts';
import { applyThemePref, initSystemThemeWatcher, resolveEffectiveTheme } from '../storage/theme.ts';

// Expose lightweight 3D tabletop engine to Review Viewer (public/portal/viewer.js) so
// raw paipu replay & AI review (MAKA-style overlay) share the exact same 3D engine & custom mat library.
if (typeof window !== 'undefined') {
  const hp = ((window as unknown as Record<string, unknown>).HoloPortal || {}) as Record<string, unknown>;
  (window as unknown as Record<string, unknown>).HoloPortal = hp;
  let cachedImgId = '';
  let cachedImgDataUrl = '';
  let cachedImgAvg = '';
  const refreshCustomMatImage = async (): Promise<boolean> => {
    try {
      const selId = getSelectedCustomMatId();
      if (!selId) {
        const changed = Boolean(cachedImgId || cachedImgDataUrl);
        cachedImgId = '';
        cachedImgDataUrl = '';
        cachedImgAvg = '';
        return changed;
      }
      if (selId === cachedImgId && cachedImgDataUrl) return false;
      const items = await listCustomMatImages();
      const hit = items.find((x) => x.id === selId);
      if (hit) {
        cachedImgId = hit.id;
        cachedImgDataUrl = hit.dataUrl;
        cachedImgAvg = hit.avgColor || '';
        return true;
      }
      cachedImgId = '';
      cachedImgDataUrl = '';
      cachedImgAvg = '';
      return false;
    } catch {
      return false;
    }
  };
  const readTablePrefs = () => {
    let matTheme = 'beige';
    let customMatColor = '';
    let customSurroundColor = '';
    let tileBackTheme = 'amber';
    let customTileBackColor = '';
    try {
      const raw = localStorage.getItem('pr_play_lobby_prefs_v1');
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.tableMatTheme === 'string') matTheme = p.tableMatTheme;
        if (typeof p.customMatColor === 'string') customMatColor = p.customMatColor;
        if (typeof p.customSurroundColor === 'string') customSurroundColor = p.customSurroundColor;
        if (typeof p.tileBackTheme === 'string') tileBackTheme = p.tileBackTheme;
        if (typeof p.customTileBackColor === 'string') customTileBackColor = p.customTileBackColor;
      }
    } catch {
      // ignore
    }
    const selId = getSelectedCustomMatId();
    const useImg = Boolean(selId && selId === cachedImgId && cachedImgDataUrl);
    return {
      matTheme,
      customMatColor: useImg ? '' : customMatColor,
      customMatImage: useImg ? cachedImgDataUrl : '',
      customMatImageAvgColor: useImg ? cachedImgAvg : '',
      customSurroundColor,
      tileBackTheme,
      customTileBackColor,
    };
  };
  void refreshCustomMatImage();
  hp.table3d = {
    Table3DCanvasRenderer,
    compute3DSelfHandLayout,
    getBorderless3DTileUrl,
    isDoraOrRedTile,
    preloadAll3DTileTextures,
    resolve2DTableSurround,
    resolveMatTheme,
    resolveTileBackTheme,
    readTablePrefs,
    refreshCustomMatImage,
  };
}
import {
  detectPaipuPlatformAndRoom,
  getPlayOnEnginePref,
  resolveEffectiveMiaiBotForPaipu,
} from '../storage/roomReviewPrefs.ts';
import {
  MAX_PAIPU_UPLOAD_BYTES,
  safeJsonParse,
  sanitizeImportedReview,
} from '../parsers/sanitize.ts';
import {
  OFFICIAL_MODEL_CATALOG,
  PRISM_V4_CATALOG_ENTRIES,
  downloadCatalogModelToVault,
  hasAnyPrismV4Installed,
  hasLegacyPrismV3Installed,
  isCatalogModelInstalled,
  type CatalogModelEntry,
} from '../storage/modelCatalog.ts';
import {
  deleteStoredModel,
  getStorageBackendInfo,
  listStoredModels,
  loadModelBytes,
} from '../storage/modelVault.ts';
import {
  getDesktopFullscreen,
  getDesktopZoom,
  getDesktopZoomLocked,
  readDesktopClipboardText,
  registerDesktopFileOpenCallback,
  setDesktopZoom,
  setDesktopZoomLocked,
  stepDesktopZoom,
  subscribeDesktopFullscreen,
  subscribeDesktopZoom,
  toggleDesktopFullscreen,
} from '../native/desktopBridge.ts';
import {
  checkNativeAndroidUpdate,
  getFloatingBubblePref,
  getNativeUpdateDownloadState,
  hasNativeOverlayPermission,
  isAndroidNativeApp,
  isDesktopNativeApp,
  isFloatingBubbleSupported,
  isMobileDevice,
  isNativeApp,
  isSelfUpdateEnabled,
  isNativeFloatingBubbleRunning,
  isNativeMikiriAvailable,
  notifyNativeReviewComplete,
  readNativeClipboardText,
  saveTextDownloadFile,
  registerNativeAuthHandler,
  registerNativeBackHandler,
  registerNativeBubbleHandlers,
  registerNativeFocusHandler,
  requestNativeOverlayPermission,
  setFloatingBubblePref,
  setNativeFloatingBubbleEnabled,
  startNativeBackgroundTask,
  stopNativeBackgroundTask,
  subscribeNativeUpdateState,
  updateNativeBackgroundTask,
  updateNativeFloatingBubble,
  type NativeUpdateDownloadState,
  type NativeUpdateInfo,
} from '../native/androidBridge.ts';
import {
  captureAuthCallbackFromHash,
  exchangeAuthCode,
  fetchAuthProviders,
  fetchCurrentUser,
  getLastSyncAt,
  getAuthToken,
  resetCloudSession,
  getSyncApiBase,
  installAutoCloudSyncListeners,
  consumeAuthCallback,
  SyncConflictError,
  syncWithCloud,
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
  getDefaultStatsModePref,
  getLibraryModelOrder,
  getPrimaryReviewModel,
  getQuizStats,
  getStatsOnlyMine,
  getUserNicknameEntries,
  getUserNicknames,
  matchesUserNickname,
  NICKNAME_PLATFORM_LABELS,
  normalizeNicknamePlatform,
  recordQuizResult,
  removeUserNickname,
  resetQuizStats,
  resetQuizStreak,
  resolveDefaultStatsMode,
  resolveEffectivePlayerName,
  setDefaultStatsModePref,
  setStatsOnlyMine,
  type DefaultStatsModePref,
  type NicknameEntry,
  type NicknamePlatform,
  type QuizStats,
} from '../storage/userProfile.ts';
import type { LivePlayController } from './playView.ts';
import {
  renderBackgroundReviewBanner,
  renderBackgroundUpdateBanner,
  showConfirmModal,
  showNativeUpdateModal,
  syncOpenUpdateModalState,
} from './modals.ts';
import {
  dismissIosPwaInlineBanner,
  hasSeenOnboardingGuide,
  isIosDevice,
  isRunningStandalonePwa,
  loadDemoSampleReview,
  openIosPwaGuideModal,
  openOnboardingGuideModal,
  shouldShowIosPwaInlineBanner,
} from './onboardingModal.ts';
import { openFeedbackModal } from './feedbackModal.ts';
import {
  applyShellI18n,
  getLangLocked,
  getSavedLang,
  normalizeLang,
  setLangLocked,
  setSavedLang,
  SHELL_NAV_LABELS,
  translateDomTree,
  translateText,
  type AppLang,
} from './i18n.ts';
import {
  alignHorizontalScrollContainer,
  captureHorizontalScrollMap,
  computeAnchoredPopoverPos,
  esc,
  fmtBytes,
  fmtDate,
  formatPrismLabel,
  formatPrismPickerMeta,
  isPrismV3LegacyVersion,
  MIAI_BOT_LABELS,
  MIAI_BOT_TRAITS_3P,
  MIAI_BOT_TRAITS_4P,
  miaiModelVersionFor,
  prismVersionSortRank,
  renderActionChip,
  parseReviewIds,
  releaseHref,
  restoreHorizontalScrollMap,
  SVG_CHECK,
  SVG_DOWNLOAD,
  SVG_FILE,
  SVG_UPLOAD,
  tileSvgPath,
} from './uiUtils.ts';
import { pathForView, titleForView, viewFromLocation, type AppView } from './routes.ts';

type AnalyticsViewModule = typeof import('./analyticsView.ts');
type AccountViewModule = typeof import('./accountView.ts');
type ModelsViewModule = typeof import('./modelsView.ts');
type ViewerBridgeModule = typeof import('./viewerBridge.ts');

let cachedAnalyticsView: AnalyticsViewModule | null = null;
let cachedAccountView: AccountViewModule | null = null;
let cachedModelsView: ModelsViewModule | null = null;
let cachedViewerBridge: ViewerBridgeModule | null = null;

async function loadViewerBridge(): Promise<ViewerBridgeModule> {
  if (!cachedViewerBridge) {
    cachedViewerBridge = await import('./viewerBridge.ts');
  }
  return cachedViewerBridge;
}

function detachActiveViewerIfLoaded(): void {
  cachedViewerBridge?.detachActiveViewer();
}

function clearViewerUrlParamsSafe(): void {
  if (cachedViewerBridge) {
    cachedViewerBridge.clearViewerUrlParams();
    return;
  }
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const k of ['review', 'paipu', 'seat', 'round', 'step', 'model']) {
      if (url.searchParams.has(k)) {
        url.searchParams.delete(k);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    // ignore
  }
}

interface ModelRunTarget {
  key: string;
  model: StoredModelMeta;
  bot?: string;
  modelVersion: string;
  title: string;
  subtitle: string;
}

export class PaipuReviewApp {
  private readonly root: HTMLElement;
  private readonly toastEl: HTMLElement;
  private toastTimer: number | null = null;

  private view: AppView = 'review';
  private lang: AppLang = getSavedLang();
  private langLocked: boolean = getLangLocked();
  private zoomLocked: boolean = getDesktopZoomLocked();
  private renderRafId: number | null = null;
  private langSwitchSeq = 0;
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
  private apiDraft: string | null = null;
  private accountRequest = 0;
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
  // Library batch additional-model review state
  private libBatchOpen = false;
  private libBatchRunning = false;
  private libBatchCancel = false;
  private libBatchSelectedKey = '';
  private libBatchScope: 'filtered' | 'all' = 'all';
  private libBatchDone = 0;
  private libBatchTotal = 0;
  private libBatchDetail = '';

  // Clipboard auto-detect banner state
  private clipBannerText = '';
  private clipBannerPlatform = '';
  private clipDismissedText = '';
  private lastLoadedPaipuUrl = '';
  // Android floating bubble & background review queue state
  private bgReviewQueue: Array<{ url: string; platform: string }> = [];
  private bgQueueProcessing = false;
  private bgQueueActiveUrl = '';
  private pendingFloatingBubbleEnable = false;
  private bubbleLastToggleAt = 0;
  // Navigation history tracking for reliable Back (Web, Desktop, Android)
  private currentHistoryIdx = 0;
  private prevViewBeforeNav: AppView | null = null;

  // Background review state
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
    macosUrl: string;
    macosVer: string;
    linuxUrl: string;
    linuxVer: string;
  } = {
    androidUrl: 'https://github.com/Hot6Mania/paipu-review/releases/latest',
    androidVer: '',
    windowsUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
    windowsVer: '',
    macosUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
    macosVer: '',
    linuxUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
    linuxVer: '',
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
    onlyMine: false,
    query: '',
    sort: 'recent',
  };
  private libFiltersOpen = false;
  private reviewModelDescOpen = false;
  private libPlayStyleMode: GameMode = '4p';
  private libPlayStyleModeUserPicked = false;

  // AI Analytics page state
  private anMode: GameMode = '4p';
  private anModeUserPicked = false;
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
  private quizIncludeTenpaiBreak: boolean = (() => {
    try {
      return localStorage.getItem('pr_quiz_include_tenpai_break') === '1';
    } catch {
      return false;
    }
  })();
  private quizSitFilter: QuizSituationFilter = 'all';
  private quizTurnFilter: QuizTurnStageFilter = 'all';
  private quizSort: 'random' | 'loss' | 'recent' = 'random';
  private quizModelFilter = 'all';
  private quizPaipuFilter = 'all';
  private quizSelectedPaipuIds = new Set<string>();
  private quizGamePickerOpen = false;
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
  // Scenario Studio ('국면 제작기') controller
  private scenarioEditor: import('./scenarioEditorView.ts').ScenarioEditorController | null = null;

  // Active viewer state (for instant language reload)
  private activeRawPaipu: ParsedPaipu | null = null;
  private pendingRawReviewJump: { paipuId: string; roundIdx: number; stepIdx: number } | null = null;
  private midGameReviewPaipuId: string | null = null;
  private pendingSettingsTab: import('./accountView.ts').SettingsTabKey | null = null;
  private activeViewerArgs: {
    review: ReviewResultV1;
    focusSeat: number;
    roundIdx?: number;
    stepIdx?: number;
  } | null = null;
  private playOnReturnToEditor = false;
  private playOnReturnViewerArgs: {
    review: ReviewResultV1;
    focusSeat: number;
    roundIdx?: number;
    stepIdx?: number;
  } | null = null;
  private editorReturnViewerArgs: {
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

  public isPullToRefreshBusy(): boolean {
    return (
      this.running ||
      this.libBatchRunning ||
      this.modelBusy ||
      Boolean(this.downloadingId) ||
      this.convertingUrl
    );
  }

  public isPullToRefreshTopbarOnly(): boolean {
    return this.view === 'play' || this.view === 'editor';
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
    window.addEventListener('pr-session-ended', () => {
      ++this.accountRequest;
      this.cloudUser = null;
      this.cloudLastSyncAt = 0;
      this.updateAccountButton();
      if (this.view === 'account') this.render();
    });
    installAutoCloudSyncListeners(() => {
      this.cloudLastSyncAt = getLastSyncAt();
      this.updateAccountButton();
    }, (operation) => {
      if (operation === 'delete') {
        this.showToast('기기에서 삭제했지만 클라우드에서 삭제하지 못했습니다. 다음 동기화에서 다시 내려받을 수 있습니다.');
      } else {
        this.showToast('기기의 변경 사항을 클라우드에 저장하지 못했습니다. 로그인과 연결 상태를 확인해 주세요.');
      }
    });
    registerNativeAuthHandler((fragment) => {
      const { code, linked, error: err } = consumeAuthCallback(fragment);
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
    registerNativeBackHandler(() => this.handleAndroidBack());
    window.addEventListener('popstate', (ev: PopStateEvent) => {
      void this.handlePopState(ev);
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
    void this.initCloudAccount(Boolean(authCb.code || authCb.linked));
    if (isDesktopNativeApp()) {
      document.documentElement.dataset.desktopApp = '1';
      registerDesktopFileOpenCallback(({ name, content }) => {
        if (!content) return;
        this.switchView('review');
        void this.handlePaipuText(content, name || 'opened_paipu.jsonl');
      });
      const zoomSeg = document.getElementById('pr-zoom-seg');
      const zoomOutBtn = document.getElementById('pr-zoom-out');
      const zoomResetBtn = document.getElementById('pr-zoom-reset');
      const zoomInBtn = document.getElementById('pr-zoom-in');
      const syncZoomLbl = (scale: number) => {
        const pctStr = `${Math.round(scale * 100)}%`;
        if (zoomResetBtn) zoomResetBtn.textContent = pctStr;
        const acctVal = document.getElementById('pr-acct-zoom-val');
        if (acctVal) acctVal.textContent = pctStr;
        document.querySelectorAll<HTMLButtonElement>('[data-acct-zoom]').forEach((b) => {
          b.classList.toggle('active', Number(b.dataset.acctZoom) === Math.round(scale * 100));
        });
      };
      zoomSeg?.classList.remove('hidden');
      syncZoomLbl(getDesktopZoom());
      subscribeDesktopZoom(syncZoomLbl);
      zoomOutBtn?.addEventListener('click', () => void stepDesktopZoom(-0.1));
      zoomResetBtn?.addEventListener('click', () => void setDesktopZoom(1.0));
      zoomInBtn?.addEventListener('click', () => void stepDesktopZoom(0.1));

      const fsBtn = document.getElementById('pr-fullscreen-btn');
      const fsEnterIco = document.getElementById('pr-icon-fs-enter');
      const fsExitIco = document.getElementById('pr-icon-fs-exit');
      const syncFsBtn = (enabled: boolean) => {
        fsBtn?.classList.toggle('is-active', enabled);
        fsBtn?.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        fsEnterIco?.classList.toggle('hidden', enabled);
        fsExitIco?.classList.toggle('hidden', !enabled);
        const tip = translateText(enabled ? '창 모드로 돌아가기 · F11' : '전체 창모드 전환 · F11', this.lang);
        if (fsBtn) {
          fsBtn.title = tip;
          fsBtn.setAttribute('aria-label', tip);
        }
        document.querySelectorAll<HTMLButtonElement>('[data-acct-display-mode]').forEach((b) => {
          b.classList.toggle('active', (b.dataset.acctDisplayMode === 'fullscreen') === enabled);
        });
      };
      fsBtn?.classList.remove('hidden');
      syncFsBtn(getDesktopFullscreen());
      subscribeDesktopFullscreen(syncFsBtn);
      fsBtn?.addEventListener('click', () => void toggleDesktopFullscreen());
    }

    if (isNativeApp()) {
      this.nativeUpdateDownloadState = getNativeUpdateDownloadState();
      renderBackgroundUpdateBanner(this.nativeUpdateDownloadState, this.lang, this.showToast);
      subscribeNativeUpdateState((st) => this.handleNativeUpdateStateChange(st));
      void this.checkAndroidUpdateOnLaunch();
    } else if (!isRunningStandalonePwa()) {
      void this.loadWebAppDownloads();
    }

    this.installClipboardAutoDetect();
    this.installViewerLivePlayBridge();

    // Show large-font welcome guide once on first visit when no reviews exist yet
    if (!hasSeenOnboardingGuide() && this.view === 'review' && this.allRecords.length === 0) {
      window.setTimeout(() => {
        if (this.view === 'review') this.openFirstVisitGuide();
      }, 250);
    }
  }

  private openDemoSampleReview(): void {
    void (async () => {
      const sample = await loadDemoSampleReview();
      this.showToast('샘플 패보 체험 화면을 열었어요.');
      await this.openReviewInViewer(
        sample.primary,
        sample.focusSeat,
        undefined,
        { extraCompanions: sample.companions },
      );
    })();
  }

  private openFirstVisitGuide(): void {
    openOnboardingGuideModal({
      hasModels: this.models.length > 0,
      onTrySample: () => this.openDemoSampleReview(),
      onGotoModels: () => this.switchView('models'),
      onOpenIosPwa: () => openIosPwaGuideModal(),
    });
  }

  private detectClipboardPaipu(raw: string): { text: string; platform: string } | null {
    const s = raw.trim();
    if (!s || s.length > 420 || s.includes('\n')) return null;
    // Never trigger on local file/folder paths (e.g. C:\Users\...\holo-tracker_reports)
    if (/^(?:[a-zA-Z]:[\\/]|\\\\|file:|\/)/i.test(s)) return null;
    if (!isLikelyPaipuUrlOrId(s)) return null;

    if (
      /\d{6}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(s) ||
      /^https?:\/\/[^/\s]*(?:mahjongsoul|maj-soul|majsoul)[^\s]*[?&]paipu=/i.test(s)
    ) {
      return { text: s, platform: '작혼' };
    }
    if (
      /\d{10}gm-[0-9a-f]{4}-[0-9a-f]{4,5}-[0-9a-f]{8}/i.test(s) ||
      /^https?:\/\/[^/\s]*tenhou\.net\/[^\s]*[?&]log=/i.test(s)
    ) {
      return { text: s, platform: '천봉' };
    }
    if (
      /^https?:\/\/[^/\s]*(?:mahjong-jp\.com|riichicity\.com)/i.test(s) ||
      (/^[a-zA-Z0-9]{20}(?:@[0-3])?$/.test(s) && /[a-zA-Z]/.test(s) && /\d/.test(s))
    ) {
      return { text: s, platform: '마작일번가' };
    }
    if (
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(s) ||
      /^https?:\/\/[^/\s]*(?:holo-jong\.com|holo-paipu)/i.test(s)
    ) {
      return { text: s, platform: '홀로라이브 마작' };
    }
    return null;
  }

  private async readClipboardTextSafe(userInitiated = false): Promise<string> {
    if (isAndroidNativeApp()) {
      const nativeClip = readNativeClipboardText();
      if (nativeClip !== null) {
        return nativeClip;
      }
    }
    if (isDesktopNativeApp()) {
      const desktopClip = await readDesktopClipboardText(userInitiated ? undefined : 2048);
      if (desktopClip !== null) {
        return desktopClip;
      }
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return '';
    // On web browsers during passive focus checks, only read if permission is already granted
    // (never trigger unsolicited permission prompts); user-initiated clicks may prompt cleanly.
    if (!userInitiated && !isNativeApp() && navigator.permissions?.query) {
      try {
        const st = await navigator.permissions.query({
          name: 'clipboard-read' as PermissionName,
        });
        if (st.state !== 'granted') return '';
      } catch {
        return '';
      }
    }
    try {
      return (await navigator.clipboard.readText()) || '';
    } catch {
      return '';
    }
  }

  private installClipboardAutoDetect(): void {
    let lastClipSuccessMs = 0;
    let clipCheckInFlight = false;
    let clipCheckQueued = false;
    const checkClip = async () => {
      if (this.running || this.convertingUrl || this.libBatchRunning) return;
      const now = Date.now();
      if (now - lastClipSuccessMs < 300) return;
      if (clipCheckInFlight) {
        clipCheckQueued = true;
        return;
      }
      clipCheckInFlight = true;
      try {
        const text = await this.readClipboardTextSafe(false);
        if (text) {
          lastClipSuccessMs = Date.now();
        }
        const found = this.detectClipboardPaipu(text);
        if (!found) return;
        if (
          found.text === this.clipDismissedText ||
          found.text === this.clipBannerText ||
          found.text === this.paipuUrlInput.trim() ||
          found.text === this.lastLoadedPaipuUrl
        ) {
          return;
        }
        this.clipBannerText = found.text;
        this.clipBannerPlatform = found.platform;
        this.renderClipboardBanner();
      } catch {
        // ignore clipboard permission errors
      } finally {
        clipCheckInFlight = false;
        if (clipCheckQueued) {
          clipCheckQueued = false;
          window.setTimeout(() => void checkClip(), 120);
        }
      }
    };
    registerNativeFocusHandler(() => {
      if (this.pendingFloatingBubbleEnable && hasNativeOverlayPermission()) {
        this.pendingFloatingBubbleEnable = false;
        this.bubbleLastToggleAt = Date.now();
        setFloatingBubblePref(true);
        setNativeFloatingBubbleEnabled(true);
        this.syncFloatingBubbleStatus();
        this.showToast('플로팅 빠른 복기 버블을 켰습니다.');
        if (this.view === 'account' || this.view === 'review') this.render();
      } else if (
        isFloatingBubbleSupported() &&
        Date.now() - this.bubbleLastToggleAt > 1500
      ) {
        const running = isNativeFloatingBubbleRunning();
        if (running !== getFloatingBubblePref()) {
          setFloatingBubblePref(running);
          if (this.view === 'account' || this.view === 'review') this.render();
        }
      }
      void checkClip();
    });
    registerNativeBubbleHandlers({
      onEnqueue: (rawUrl) => {
        void this.enqueueBubblePaipuUrl(rawUrl);
      },
      onClosedByUser: () => {
        this.pendingFloatingBubbleEnable = false;
        setFloatingBubblePref(false);
        if (this.view === 'account' || this.view === 'review') this.render();
      },
    });
    if (isFloatingBubbleSupported() && getFloatingBubblePref()) {
      if (hasNativeOverlayPermission()) {
        setNativeFloatingBubbleEnabled(true);
      } else {
        setFloatingBubblePref(false);
      }
    }
    this.maybeShowFloatingBubbleTip();
    window.addEventListener('focus', () => void checkClip());
    window.addEventListener('blur', () => this.hideBubbleHelpPopup());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void checkClip();
      else this.hideBubbleHelpPopup();
    });
    window.setTimeout(() => void checkClip(), 300);
  }

  private maybeShowFloatingBubbleTip(): void {
    if (!isFloatingBubbleSupported() || getFloatingBubblePref()) return;
    const TIP_KEY = 'pr_android_bubble_tip_seen_v1';
    try {
      if (localStorage.getItem(TIP_KEY) === '1') return;
    } catch {
      return;
    }
    if (document.getElementById('pr-bubble-tip-pop')) return;

    const markSeenAndClose = () => {
      try {
        localStorage.setItem(TIP_KEY, '1');
      } catch {
        // ignore
      }
      document.getElementById('pr-bubble-tip-pop')?.remove();
    };

    window.setTimeout(() => {
      if (!isFloatingBubbleSupported() || getFloatingBubblePref()) return;
      if (document.getElementById('pr-bubble-tip-pop')) return;
      const el = document.createElement('aside');
      el.id = 'pr-bubble-tip-pop';
      el.className = 'pr-bubble-tip-pop';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', '빠른 복기 버블도 사용할 수 있어요');
      el.innerHTML = `
        <div class="pr-bubble-tip-hd">
          <span class="pr-bubble-tip-badge" data-no-i18n="1">TIP</span>
          <strong>빠른 복기 버블도 사용할 수 있어요</strong>
          <button type="button" class="pr-bubble-tip-x" id="pr-bubble-tip-close" aria-label="확인">×</button>
        </div>
        <p class="pr-bubble-tip-desc">
          다른 앱 위에 작은 버블을 띄워두고 패보 링크를 복사해 누르면 바로 복기할 수 있어요. 여러 판을 연달아 복기할 때 특히 편하고, 새 복기 화면이나 설정에서 언제든지 켜고 끌 수 있어요.
        </p>
        <div class="pr-bubble-tip-acts">
          <button type="button" class="pr-bubble-tip-btn is-primary" id="pr-bubble-tip-enable">지금 켜보기</button>
          <button type="button" class="pr-bubble-tip-btn" id="pr-bubble-tip-settings">설정 열기</button>
          <button type="button" class="pr-bubble-tip-btn is-ghost" id="pr-bubble-tip-ok">확인</button>
        </div>
      `;
      document.body.appendChild(el);
      translateDomTree(el, this.lang);

      el.querySelector('#pr-bubble-tip-enable')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        markSeenAndClose();
        this.handleFloatingBubbleToggle(true);
      });
      el.querySelector('#pr-bubble-tip-settings')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        markSeenAndClose();
        this.switchView('account');
        try {
          window.scrollTo({ top: 0 });
        } catch {
          // ignore
        }
      });
      el.querySelector('#pr-bubble-tip-ok')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        markSeenAndClose();
      });
      el.querySelector('#pr-bubble-tip-close')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        markSeenAndClose();
      });
    }, 650);
  }

  private handleFloatingBubbleToggle(enabled: boolean): void {
    if (!isFloatingBubbleSupported()) return;
    this.bubbleLastToggleAt = Date.now();
    if (!enabled) {
      this.pendingFloatingBubbleEnable = false;
      setFloatingBubblePref(false);
      setNativeFloatingBubbleEnabled(false);
      this.showToast('플로팅 빠른 복기 버블을 껐습니다.');
      if (this.view === 'account' || this.view === 'review') this.render();
      return;
    }
    if (!hasNativeOverlayPermission()) {
      this.pendingFloatingBubbleEnable = true;
      setFloatingBubblePref(false);
      this.showToast('「다른 앱 위에 표시」 권한을 허용한 뒤 돌아오면 버블이 켜집니다.');
      requestNativeOverlayPermission();
      if (this.view === 'account' || this.view === 'review') this.render();
      return;
    }
    this.pendingFloatingBubbleEnable = false;
    setFloatingBubblePref(true);
    const ok = setNativeFloatingBubbleEnabled(true);
    if (!ok) {
      setFloatingBubblePref(false);
      this.showToast('버블을 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.');
      if (this.view === 'account' || this.view === 'review') this.render();
      return;
    }
    this.syncFloatingBubbleStatus();
    this.showToast('플로팅 빠른 복기 버블을 켰습니다.');
    if (this.view === 'account' || this.view === 'review') this.render();
  }

  private activeBubbleHelpSelectBlocker: ((ev: Event) => void) | null = null;

  private showBubbleHelpPopup(anchorEl?: HTMLElement | null): void {
    let el = document.getElementById('pr-bubble-help-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pr-bubble-help-toast';
      el.className = 'pr-bubble-help-toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.innerHTML = `
        <div class="pr-bubble-help-toast-body">
          <strong class="pr-bubble-help-toast-title"></strong>
          <p class="pr-bubble-help-toast-desc"></p>
        </div>
      `;
      document.body.appendChild(el);
    }

    const titleEl = el.querySelector<HTMLElement>('.pr-bubble-help-toast-title');
    const descEl = el.querySelector<HTMLElement>('.pr-bubble-help-toast-desc');
    if (titleEl) titleEl.textContent = translateText('빠른 복기 버블', this.lang);
    if (descEl) {
      descEl.textContent = translateText(
        '다른 앱을 쓰다가 패보 링크를 복사한 뒤 화면에 떠 있는 버블을 누르면 바로 복기가 시작돼요. 여러 판을 이어서 보고 싶을 때도 링크를 복사할 때마다 눌러두면 차례대로 알아서 복기해 줍니다.',
        this.lang,
      );
    }

    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;
    const popW = el.offsetWidth || Math.min(vw - 24, 340);
    const popH = el.offsetHeight || 110;
    if (anchorEl && anchorEl.isConnected) {
      const r = anchorEl.getBoundingClientRect();
      const pos = computeAnchoredPopoverPos(
        { left: r.left, top: r.top, width: r.width, height: r.height },
        popW,
        popH,
        vw,
        vh,
      );
      el.style.left = `${pos.left}px`;
      el.style.top = `${pos.top}px`;
      el.style.setProperty('--arrow-x', `${pos.arrowX}px`);
      el.classList.toggle('is-below', pos.placement === 'below');
      el.classList.toggle('is-above', pos.placement === 'above');
    } else {
      el.style.left = `${Math.round(Math.max(12, (vw - popW) / 2))}px`;
      el.style.top = `${Math.round(Math.max(12, vh - popH - 24))}px`;
      el.style.setProperty('--arrow-x', '50%');
      el.classList.remove('is-below', 'is-above');
    }

    el.classList.add('is-open');
  }

  private hideBubbleHelpPopup(): void {
    const el = document.getElementById('pr-bubble-help-toast');
    if (el) el.classList.remove('is-open');
    document.body.classList.remove('pr-no-select');
    if (this.activeBubbleHelpSelectBlocker) {
      document.removeEventListener('selectstart', this.activeBubbleHelpSelectBlocker);
      this.activeBubbleHelpSelectBlocker = null;
    }
  }

  private bindBubbleHelpHoldButton(btn: HTMLElement | null): void {
    if (!btn) return;
    let active = false;
    const blockSelect = (ev: Event) => {
      ev.preventDefault();
    };
    const onShow = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev instanceof PointerEvent) {
        try {
          btn.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
      }
      if (!active) {
        active = true;
        document.body.classList.add('pr-no-select');
        try {
          window.getSelection?.()?.removeAllRanges?.();
        } catch {
          // ignore
        }
        if (this.activeBubbleHelpSelectBlocker) {
          document.removeEventListener('selectstart', this.activeBubbleHelpSelectBlocker);
        }
        this.activeBubbleHelpSelectBlocker = blockSelect;
        document.addEventListener('selectstart', blockSelect);
      }
      btn.classList.add('is-open');
      this.showBubbleHelpPopup(btn);
    };
    const onHide = () => {
      if (!active && !btn.classList.contains('is-open')) return;
      active = false;
      btn.classList.remove('is-open');
      this.hideBubbleHelpPopup();
    };
    // Prevent mobile WebView touch-drag from triggering native text selection on adjacent labels
    btn.addEventListener('touchstart', (ev) => {
      ev.preventDefault();
    }, { passive: false });
    btn.addEventListener('touchmove', (ev) => {
      if (active) ev.preventDefault();
    }, { passive: false });
    btn.addEventListener('touchend', onHide);
    btn.addEventListener('touchcancel', onHide);
    btn.addEventListener('pointerdown', onShow);
    btn.addEventListener('pointerup', onHide);
    btn.addEventListener('pointercancel', onHide);
    btn.addEventListener('lostpointercapture', onHide);
    btn.addEventListener('blur', onHide);
    btn.addEventListener('selectstart', (ev) => ev.preventDefault());
    btn.addEventListener('contextmenu', (ev) => ev.preventDefault());
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    btn.addEventListener('keydown', (ev) => {
      if (ev.key === ' ' || ev.key === 'Enter') onShow(ev);
    });
    btn.addEventListener('keyup', (ev) => {
      if (ev.key === ' ' || ev.key === 'Enter') onHide();
    });
  }

  private syncFloatingBubbleStatus(override?: {
    state?: 'idle' | 'converting' | 'reviewing' | 'done' | 'error';
    progress?: number;
    detail?: string;
    doneLabel?: string;
  }): void {
    if (!isFloatingBubbleSupported()) return;
    const state =
      override?.state ??
      (this.running ? 'reviewing' : this.convertingUrl ? 'converting' : 'idle');
    const progress = override?.progress ?? (this.running ? this.computeReviewPct() : 0);
    const detail = override?.detail ?? (this.progress?.detail || this.convertStatusText || '');
    updateNativeFloatingBubble({
      state,
      progress,
      queueCount: this.bgReviewQueue.length,
      detail,
      doneLabel: override?.doneLabel ?? '',
    });
  }

  private resolveAutoTargetsForPaipu(paipu: ParsedPaipu, seatIdx: number): ModelRunTarget[] {
    const targets = this.availableRunTargets(paipu.mode);
    if (targets.length === 0) return [];
    const recBot = recommendedMiaiBotForPaipu(paipu, seatIdx);
    const recPrismStyle = recommendedPrismV4StyleForPaipu(paipu, seatIdx);
    const preferredMiai =
      targets.find((t) => t.model.engine === 'miai' && t.bot === recBot) ||
      targets.find((t) => t.model.engine === 'miai' && t.bot === 'B') ||
      targets.find((t) => t.model.engine === 'miai' && t.bot === 'H');
    const isPrismV4Target = (t?: ModelRunTarget) =>
      Boolean(t && t.model.engine === 'prism' && t.modelVersion.toLowerCase().includes('v4'));
    const preferredPrism =
      (paipu.mode === '4p'
        ? targets.find(
            (t) =>
              t.model.engine === 'prism' &&
              t.modelVersion.toLowerCase() === `epsilon-prism-v4-${recPrismStyle}`,
          ) ||
          targets.find(
            (t) =>
              t.model.engine === 'prism' &&
              t.modelVersion.toLowerCase() === 'epsilon-prism-v4-balance',
          ) ||
          targets.find((t) => isPrismV4Target(t))
        : undefined) || targets.find((t) => t.model.engine === 'prism');
    const savedKeys = this.resolveSavedTargetKeysForMode(paipu.mode, targets);
    if (savedKeys.length > 0) {
      const byKey = new Map(targets.map((t) => [t.key, t]));
      const savedMiaiKeys = savedKeys.filter((k) => byKey.get(k)?.model.engine === 'miai');
      const savedPrismV4Keys = savedKeys.filter((k) => isPrismV4Target(byKey.get(k)));
      const resolved: ModelRunTarget[] = [];
      const seen = new Set<string>();
      for (const k of savedKeys) {
        const chosen =
          preferredMiai && savedMiaiKeys.length === 1 && k === savedMiaiKeys[0]
            ? preferredMiai
            : preferredPrism &&
                isPrismV4Target(preferredPrism) &&
                savedPrismV4Keys.length === 1 &&
                k === savedPrismV4Keys[0]
              ? preferredPrism
              : byKey.get(k);
        if (chosen && !seen.has(chosen.key)) {
          seen.add(chosen.key);
          resolved.push(chosen);
        }
      }
      if (resolved.length > 0) return resolved;
    }
    const configuredPrimary = getPrimaryReviewModel(paipu.mode).toLowerCase();
    const configuredTarget = configuredPrimary
      ? targets.find((t) => t.modelVersion.toLowerCase() === configuredPrimary)
      : undefined;
    if (configuredTarget) return [configuredTarget];
    if ((!isNativeApp() || isMobileDevice()) && preferredPrism) {
      return [preferredPrism];
    }
    const defaults: ModelRunTarget[] = [];
    if (preferredMiai) defaults.push(preferredMiai);
    const pxr = targets.find((t) => t.model.engine === 'pxr');
    if (pxr) defaults.push(pxr);
    if (preferredPrism) defaults.push(preferredPrism);
    return defaults.length > 0 ? defaults : [targets[0]];
  }

  private resolveFocusSeatForPaipu(paipu: ParsedPaipu): number {
    const detected = detectPaipuPlatformAndRoom(paipu);
    const nickIdx = paipu.seats.findIndex((s) =>
      matchesUserNickname(s.nickname, this.userNicknames, detected.platform ?? undefined),
    );
    if (nickIdx >= 0) return nickIdx;
    if (
      typeof paipu.preferred_seat === 'number' &&
      paipu.preferred_seat >= 0 &&
      paipu.preferred_seat < paipu.seats.length
    ) {
      return paipu.preferred_seat;
    }
    return 0;
  }

  private async enqueueBubblePaipuUrl(rawUrl: string): Promise<void> {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    if (!this.convertApiUrl) {
      this.syncFloatingBubbleStatus({ state: 'error', detail: '변환 API 주소가 설정되지 않았습니다.' });
      this.showToast('먼저 변환 API 주소를 설정해 주세요.');
      return;
    }
    const detected = this.detectClipboardPaipu(trimmed);
    const platform = detected?.platform || '패보';
    const isDup =
      trimmed === this.bgQueueActiveUrl ||
      this.bgReviewQueue.some((item) => item.url === trimmed);
    if (!isDup) {
      this.bgReviewQueue.push({ url: trimmed, platform });
      this.lastLoadedPaipuUrl = trimmed;
      this.clipDismissedText = trimmed;
    }
    this.syncFloatingBubbleStatus({
      state: this.running || this.bgQueueProcessing ? 'reviewing' : 'converting',
      detail:
        this.running || this.bgQueueProcessing
          ? `${platform} 패보 대기열 추가 (대기 ${this.bgReviewQueue.length}건)`
          : `${platform} 패보 변환 준비 중…`,
    });
    if (!this.bgQueueProcessing && !this.running && !this.convertingUrl) {
      void this.processBgReviewQueue();
    }
  }

  private async processBgReviewQueue(): Promise<void> {
    if (this.bgQueueProcessing || this.running || this.convertingUrl) return;
    if (this.bgReviewQueue.length === 0) return;
    this.bgQueueProcessing = true;
    let totalFinished = 0;
    let lastDoneLabel = '';
    try {
      while (this.bgReviewQueue.length > 0) {
        const next = this.bgReviewQueue.shift()!;
        this.bgQueueActiveUrl = next.url;
        this.syncFloatingBubbleStatus({
          state: 'converting',
          progress: 0,
          detail: `${next.platform} 패보 변환 중…`,
        });
        startNativeBackgroundTask('패보 변환 중', `${next.platform} 패보 불러오는 중…`);
        let parsed: ParsedPaipu;
        try {
          parsed = await convertPaipuUrlViaApi({
            paipuUrl: next.url,
            apiBase: this.convertApiUrl,
            onStatus: (st) => {
              this.syncFloatingBubbleStatus({
                state: 'converting',
                progress: 0,
                detail: st.message,
              });
              updateNativeBackgroundTask('패보 변환 중', st.message, 0, 0);
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.showToast(`큐 패보 변환 실패: ${msg}`);
          this.syncFloatingBubbleStatus({ state: 'error', detail: `변환 실패: ${msg}` });
          continue;
        }

        const focusSeat = this.resolveFocusSeatForPaipu(parsed);
        const targets = this.resolveAutoTargetsForPaipu(parsed, focusSeat);
        if (targets.length === 0) {
          this.showToast(`${parsed.mode.toUpperCase()} 로컬 모델이 없어 백그라운드 복기를 건너뛰었습니다.`);
          this.syncFloatingBubbleStatus({ state: 'error', detail: `${parsed.mode.toUpperCase()} 로컬 모델 없음` });
          continue;
        }

        this.running = true;
        this.runStartedAt = performance.now();
        this.batchTargets = targets;
        this.batchIndex = 0;
        this.batchDoneKeys = new Set();
        this.progress = { stage: 'loading_model', completed: 0, total: 1, detail: `${targets[0].title} 로드 중…` };
        this.updateBgReviewBanner();

        const completedReviews: ReviewResultV1[] = [];
        const bytesCache = new Map<string, Uint8Array>();
        try {
          for (let i = 0; i < targets.length; i++) {
            const target = targets[i];
            this.batchIndex = i;
            const queueSuffix = this.bgReviewQueue.length > 0 ? ` · 대기 ${this.bgReviewQueue.length}건` : '';
            startNativeBackgroundTask(`${target.title} 복기 중`, `${next.platform} 패보 분석 중${queueSuffix}`);
            this.livePlay?.releaseAiPoolForReview();
            let lastBgUiEmitAt = 0;
            const emitBgProg = (p: ReviewProgress) => {
              this.progress = p;
              const nowTs = performance.now();
              const isTerminalOrStage = p.stage !== 'analyzing' || p.completed >= p.total;
              if (!isTerminalOrStage && nowTs - lastBgUiEmitAt < 120) return;
              lastBgUiEmitAt = nowTs;
              const pct = this.computeReviewPct();
              updateNativeBackgroundTask(`${target.title} 복기 중${queueSuffix}`, p.detail || '', p.completed, p.total);
              this.syncFloatingBubbleStatus({
                state: 'reviewing',
                progress: pct,
                detail: `${target.title} · ${p.detail || ''}`,
              });
              this.updateBgReviewBanner();
            };
            emitBgProg({ stage: 'loading_model', completed: 0, total: 1, detail: `${target.title} 로드 중…` });

            let weightsBytes = bytesCache.get(target.model.id);
            if (!weightsBytes) {
              weightsBytes = await loadModelBytes(target.model.id);
              bytesCache.set(target.model.id, weightsBytes);
            }
            const result =
              target.model.engine === 'miai'
                ? await (await import('../engines/miaiRunner.ts')).runMiaiReview({
                    paipu: parsed,
                    modelId: target.model.id,
                    modelBytes: weightsBytes,
                    bot: target.bot ?? 'B',
                    modelVersion: target.modelVersion,
                    seatsToAnalyze: [focusSeat],
                    backend: this.selectedMiaiBackend,
                    onProgress: emitBgProg,
                  })
                : target.model.engine === 'pxr'
                  ? await (await import('../engines/pxrRunner.ts')).runPxrReview({
                      paipu: parsed,
                      modelId: target.model.id,
                      ptBytes: weightsBytes,
                      modelVersion: target.modelVersion,
                      seatsToAnalyze: [focusSeat],
                      onProgress: emitBgProg,
                    })
                  : target.model.engine === 'custom'
                    ? await (await import('../engines/customOnnxRunner.ts')).runCustomOnnxReview({
                        paipu: parsed,
                        modelId: target.model.id,
                        onnxBytes: weightsBytes,
                        modelVersion: target.modelVersion,
                        modelMode: target.model.mode,
                        temperature: target.model.temperature,
                        seatsToAnalyze: [focusSeat],
                        onProgress: emitBgProg,
                      })
                    : await (await import('../engines/prismRunner.ts')).runPrismReview({
                      paipu: parsed,
                      modelId: target.model.id,
                      modelJson: target.model.modelJson ?? {},
                      weightsBytes,
                      modelVersion: target.modelVersion,
                      seatsToAnalyze: [focusSeat],
                      onProgress: emitBgProg,
                    });

            await saveReviewToLibrary(result, {
              focusSeat,
              sourceName: parsed.source_name,
            });
            completedReviews.push(result);
            this.batchDoneKeys.add(target.key);
            const stillNeeded = targets.slice(i + 1).some((t) => t.model.id === target.model.id);
            if (!stillNeeded) bytesCache.delete(target.model.id);
          }

          const elapsed = ((performance.now() - this.runStartedAt) / 1000).toFixed(1);
          await this.refreshData();
          totalFinished += 1;
          const prefModel = getPrimaryReviewModel(completedReviews[0].mode).toLowerCase();
          const primaryResult =
            (prefModel
              ? completedReviews.find((r) => r.model_version.toLowerCase() === prefModel)
              : undefined) || completedReviews[0];
          this.completedBgReview = {
            result: primaryResult,
            focusSeat,
            elapsed,
            count: completedReviews.length,
          };
          lastDoneLabel = `${next.platform} ${completedReviews.length}개 모델 완료 (${elapsed}초)`;
          this.updateNavBadges();
          this.updateBgReviewBanner();
          if (this.view === 'library' || this.view === 'analytics' || this.view === 'blunders') {
            this.render();
          }
          if (this.bgReviewQueue.length === 0) {
            const doneMsg =
              totalFinished > 1
                ? `대기열 ${totalFinished}국 복기 완료 · 최근 ${elapsed}초`
                : `${lastDoneLabel}`;
            notifyNativeReviewComplete('AI 복기 완료', doneMsg);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.showToast(`백그라운드 복기 오류: ${msg}`);
          this.syncFloatingBubbleStatus({ state: 'error', detail: msg });
        } finally {
          this.running = false;
          this.progress = null;
          this.batchTargets = [];
          this.batchDoneKeys = new Set();
          this.updateBgReviewBanner();
        }
      }
      if (totalFinished > 0) {
        this.syncFloatingBubbleStatus({
          state: 'done',
          progress: 100,
          detail: lastDoneLabel,
          doneLabel: totalFinished > 1 ? `총 ${totalFinished}국 복기 완료` : lastDoneLabel,
        });
      } else {
        this.syncFloatingBubbleStatus({ state: 'idle', progress: 0, detail: '' });
      }
    } finally {
      this.bgQueueActiveUrl = '';
      this.bgQueueProcessing = false;
      if (totalFinished === 0) {
        stopNativeBackgroundTask();
      }
    }
  }

  private renderClipboardBanner(): void {
    let el = document.getElementById('pr-clip-banner');
    if (!this.clipBannerText) {
      el?.remove();
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'pr-clip-banner';
      el.className = 'pr-clip-banner';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.innerHTML = `
        <div class="pr-clip-banner-info">
          <div class="pr-clip-banner-head">
            <span class="pr-pill pr-clip-banner-plat"></span>
            <strong class="pr-clip-banner-title">복사된 패보 링크가 감지되었습니다</strong>
          </div>
          <span class="pr-clip-banner-url" data-no-i18n="1"></span>
        </div>
        <div class="pr-clip-banner-acts">
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-clip-load-btn">바로 불러오기</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-clip-dismiss-btn">닫기</button>
        </div>
      `;
      document.body.appendChild(el);
      translateDomTree(el, this.lang);
      el.querySelector('#pr-clip-load-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const targetText = this.clipBannerText;
        if (!targetText) return;
        this.clipDismissedText = targetText;
        this.clipBannerText = '';
        this.renderClipboardBanner();
        this.paipuUrlInput = targetText;
        this.switchView('review');
        try {
          window.scrollTo({ top: 0 });
        } catch {
          // ignore
        }
        void this.handleConvertPaipuUrl();
      });
      el.querySelector('#pr-clip-dismiss-btn')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.clipDismissedText = this.clipBannerText;
        this.clipBannerText = '';
        this.renderClipboardBanner();
      });

      // Smooth left/right swipe-to-dismiss gesture (touch & mouse drag)
      let swipeStartX = 0;
      let swipeStartY = 0;
      let swipeStartTime = 0;
      let swipeDx = 0;
      let swiping = false;
      let swipeLockedOut = false;
      let swipePid: number | null = null;
      const bannerEl = el;

      const resetBannerSwipe = () => {
        swiping = false;
        swipeLockedOut = false;
        swipePid = null;
        swipeDx = 0;
        bannerEl.classList.remove('is-swiping');
        bannerEl.style.transition = 'transform 0.18s ease-out, opacity 0.18s ease-out';
        bannerEl.style.transform = 'translateX(-50%)';
        bannerEl.style.opacity = '';
      };

      bannerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
        if (ev.button !== 0 && ev.pointerType === 'mouse') return;
        if ((ev.target as HTMLElement | null)?.closest('button')) return;
        swipeStartX = ev.clientX;
        swipeStartY = ev.clientY;
        swipeStartTime = performance.now();
        swipeDx = 0;
        swiping = false;
        swipeLockedOut = false;
        swipePid = ev.pointerId;
        bannerEl.style.transition = 'none';
      });

      bannerEl.addEventListener('pointermove', (ev: PointerEvent) => {
        if (swipePid === null || ev.pointerId !== swipePid || swipeLockedOut) return;
        const dx = ev.clientX - swipeStartX;
        const dy = ev.clientY - swipeStartY;
        if (!swiping) {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
            swipeLockedOut = true;
            swipePid = null;
            return;
          }
          if (Math.abs(dx) < 8) return;
          swiping = true;
          bannerEl.classList.add('is-swiping');
          try {
            bannerEl.setPointerCapture(ev.pointerId);
          } catch {
            // ignore
          }
        }
        swipeDx = dx;
        bannerEl.style.transform = `translateX(calc(-50% + ${dx}px))`;
        bannerEl.style.opacity = String(Math.max(0.15, 1 - Math.abs(dx) / 210));
      });

      const finishSwipe = (ev: PointerEvent) => {
        if (swipePid === null || ev.pointerId !== swipePid) return;
        const wasSwiping = swiping;
        const dx = swipeDx;
        const dt = Math.max(1, performance.now() - swipeStartTime);
        try {
          if (bannerEl.hasPointerCapture(ev.pointerId)) bannerEl.releasePointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        swipePid = null;
        swiping = false;
        swipeLockedOut = false;
        if (!wasSwiping) {
          bannerEl.style.transition = '';
          return;
        }
        const shouldDismiss = Math.abs(dx) >= 72 || (Math.abs(dx) >= 34 && dt < 220);
        if (shouldDismiss) {
          const dir = dx >= 0 ? 1 : -1;
          bannerEl.style.transition = 'transform 0.16s ease-out, opacity 0.16s ease-out';
          bannerEl.style.transform = `translateX(calc(-50% + ${dir * Math.max(360, window.innerWidth)}px))`;
          bannerEl.style.opacity = '0';
          const dismissedTxt = this.clipBannerText;
          this.clipDismissedText = dismissedTxt;
          this.clipBannerText = '';
          window.setTimeout(() => {
            if (!this.clipBannerText) bannerEl.remove();
          }, 170);
        } else {
          resetBannerSwipe();
        }
      };

      bannerEl.addEventListener('pointerup', finishSwipe);
      bannerEl.addEventListener('pointercancel', resetBannerSwipe);
    }

    // Position cleanly below the actual rendered topbar so it NEVER covers navigation tabs
    const syncTopbarPos = (): boolean => {
      const topbarRect = document.querySelector<HTMLElement>('.topbar')?.getBoundingClientRect();
      if (topbarRect && topbarRect.bottom > 0) {
        el!.style.top = `${Math.round(topbarRect.bottom + 10)}px`;
        return true;
      }
      return false;
    };
    if (!syncTopbarPos()) {
      window.requestAnimationFrame(() => {
        syncTopbarPos();
      });
    }
    const platEl = el.querySelector<HTMLElement>('.pr-clip-banner-plat');
    if (platEl) platEl.textContent = translateText(this.clipBannerPlatform, this.lang);
    const urlEl = el.querySelector<HTMLElement>('.pr-clip-banner-url');
    if (urlEl) urlEl.textContent = this.clipBannerText;
  }

  private async loadWebAppDownloads(): Promise<void> {
    const cacheKey = 'pr_gh_dl_cache_v4';
    let cachedFresh = false;
    try {
      const cachedRaw = sessionStorage.getItem(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as {
          ts: number;
          data: {
            androidUrl: string;
            androidVer: string;
            windowsUrl: string;
            windowsVer: string;
            macosUrl: string;
            macosVer: string;
            linuxUrl: string;
            linuxVer: string;
          };
        };
        if (parsed?.data) {
          this.webAppDownloads = { ...this.webAppDownloads, ...parsed.data };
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
      const pa = a.replace(/^(?:desktop-|win-|mac-|linux-)?v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
      const pb = b.replace(/^(?:desktop-|win-|mac-|linux-)?v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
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

    const preferLinuxArm64 =
      typeof navigator !== 'undefined' &&
      /aarch64|arm64/i.test(navigator.userAgent || '') &&
      !/Android/i.test(navigator.userAgent || '');

    const next = {
      androidUrl: 'https://github.com/Hot6Mania/paipu-review/releases/latest',
      androidVer: '',
      windowsUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
      windowsVer: '',
      macosUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
      macosVer: '',
      linuxUrl: 'https://github.com/Hot6Mania/paipu-review/releases',
      linuxVer: '',
    };

    const inspectDesktopAssets = (assets: Array<{ name?: string; browser_download_url?: string }>) => {
      const winExe = assets.find((a) =>
        /^paipu-review-setup-win-v\d+\.\d+\.\d+.*\.exe$/i.test(String(a.name || '')),
      );
      if (winExe?.browser_download_url) {
        const mv = String(winExe.name || '').match(/win-(v\d+\.\d+\.\d+)/i);
        const cleanVer = mv ? mv[1] : '';
        if (cleanVer && (!next.windowsVer || cmpSemver(cleanVer, next.windowsVer) > 0)) {
          next.windowsUrl = winExe.browser_download_url;
          next.windowsVer = cleanVer;
        }
      }

      const macDmg = assets.find((a) =>
        /^paipu-review-macos-v\d+\.\d+\.\d+-universal\.dmg$/i.test(String(a.name || '')),
      );
      if (macDmg?.browser_download_url) {
        const mv = String(macDmg.name || '').match(/macos-(v\d+\.\d+\.\d+)/i);
        const cleanVer = mv ? mv[1] : '';
        if (cleanVer && (!next.macosVer || cmpSemver(cleanVer, next.macosVer) > 0)) {
          next.macosUrl = macDmg.browser_download_url;
          next.macosVer = cleanVer;
        }
      }

      const linuxArch = preferLinuxArm64 ? 'aarch64' : 'x86_64';
      const linuxRe = new RegExp(`^paipu-review-linux-v\\d+\\.\\d+\\.\\d+-${linuxArch}\\.AppImage$`, 'i');
      const linuxAppImage =
        assets.find((a) => linuxRe.test(String(a.name || ''))) ||
        assets.find((a) => /^paipu-review-linux-v\d+\.\d+\.\d+-(x86_64|aarch64)\.AppImage$/i.test(String(a.name || '')));
      if (linuxAppImage?.browser_download_url) {
        const mv = String(linuxAppImage.name || '').match(/linux-(v\d+\.\d+\.\d+)/i);
        const cleanVer = mv ? mv[1] : '';
        if (cleanVer && (!next.linuxVer || cmpSemver(cleanVer, next.linuxVer) > 0)) {
          next.linuxUrl = linuxAppImage.browser_download_url;
          next.linuxVer = cleanVer;
        }
      }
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
      }
      if (/^(?:v|win-v|mac-v|linux-v)\d+\.\d+\.\d+/.test(tag)) {
        inspectDesktopAssets(assets);
      }
    };

    try {
      // Fast path: 1 request to `/releases/latest` (contains APK + mirrored desktop installers)
      const latestResp = await fetch(
        'https://api.github.com/repos/Hot6Mania/paipu-review/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' },
      );
      if (latestResp.ok) {
        inspectRelease((await latestResp.json()) as GhRel);
      }

      // Fallback only if any platform asset was missing from Latest
      if (!next.androidVer || !next.windowsVer || !next.macosVer || !next.linuxVer) {
        for (let page = 1; page <= 3; page++) {
          const resp = await fetch(
            `https://api.github.com/repos/Hot6Mania/paipu-review/releases?per_page=100&page=${page}`,
            { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' },
          );
          if (!resp.ok) break;
          const releases = (await resp.json()) as GhRel[];
          if (!Array.isArray(releases) || releases.length === 0) break;
          for (const rel of releases) inspectRelease(rel);
          if (releases.length < 100 || (next.androidVer && next.windowsVer && next.macosVer && next.linuxVer)) break;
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
    syncOpenUpdateModalState(st, this.lang);
    renderBackgroundUpdateBanner(st, this.lang, this.showToast);

    // Live-sync Account view update card without full DOM thrashing on every percent
    if (this.view === 'account') {
      if (prevState !== st.state) {
        this.render();
      } else {
        const statusSpan = document.getElementById('pr-native-upd-status');
        if (statusSpan && st.state === 'downloading') {
          statusSpan.textContent = translateText(
            st.kind === 'ota'
              ? `v${st.version} 업데이트 준비 중… ${st.progress}%`
              : `v${st.version} 다운로드 중… ${st.progress}% (백그라운드 진행 중)`,
            this.lang,
          );
        } else if (statusSpan && st.state === 'applying') {
          statusSpan.textContent = translateText(
            `v${st.version} 업데이트 적용 중… 잠시 후 자동 재시작됩니다`,
            this.lang,
          );
        }
      }
    }
  }

  private async checkAndroidUpdateOnLaunch(): Promise<void> {
    if (!isSelfUpdateEnabled()) return;
    try {
      const info = await checkNativeAndroidUpdate();
      this.availableAndroidUpdate = info;
      if (this.view === 'account') this.render();
      if (!info.hasUpdate || (!info.apkUrl && !info.otaUrl)) return;
      this.showAndroidUpdatePrompt(info);
    } catch {
      // Silent on offline / network failure at startup
    }
  }

  private showAndroidUpdatePrompt(info: NativeUpdateInfo): void {
    showNativeUpdateModal({
      info,
      lang: this.lang,
      cachedBgState: this.nativeUpdateDownloadState,
      showToast: this.showToast,
    });
  }

  private async initCloudAccount(justLoggedIn: boolean): Promise<void> {
    const generation = ++this.accountRequest;
    const base = getSyncApiBase();
    const token = getAuthToken();
    const [providers, user] = await Promise.all([fetchAuthProviders(), fetchCurrentUser()]);
    if (generation !== this.accountRequest || base !== getSyncApiBase() || token !== getAuthToken()) return;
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
      if (notifyAlways || err instanceof SyncConflictError) {
        this.showToast(err instanceof Error ? err.message : String(err));
      }
      // Earlier transactions may have completed before this failure.
      if (!getAuthToken()) this.cloudUser = null;
      await this.refreshData().catch(() => {});
      if (this.view !== 'viewer') this.render();
    } finally {
      this.cloudSyncing = false;
      this.updateAccountButton();
      if (this.view === 'library' || this.view === 'account') this.render();
    }
  }

  private confirmDelete(title: string, message: string, confirmLabel = '삭제'): Promise<boolean> {
    return showConfirmModal(this.lang, title, message, confirmLabel);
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
        const isLeg = isPrismV3LegacyVersion(m.version, m.mode);
        const fullLbl = `Epsilon ${formatPrismLabel(m.version, 'full', m.mode)}${isLeg ? ' · 구버전' : ''}`;
        add(m.version, fullLbl, 'prism');
      } else if (m.engine === 'pxr') {
        add(m.version, m.label, 'pxr');
      } else if (m.engine === 'custom') {
        add(m.version, m.label, 'custom');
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
      const recLbl =
        r.engine === 'prism' || r.model_version.toLowerCase().includes('prism')
          ? `Epsilon ${formatPrismLabel(r.model_version, 'full', mode)}${isPrismV3LegacyVersion(r.model_version, mode) ? ' · 구버전' : ''}`
          : r.model_version;
      add(r.model_version, recLbl, r.engine);
    }
    const engRank = (e: string) => (e === 'miai' ? 0 : e === 'pxr' ? 1 : e === 'prism' ? 2 : 3);
    out.sort(
      (a, b) =>
        engRank(a.engine) - engRank(b.engine) ||
        (a.engine === 'prism' && b.engine === 'prism'
          ? prismVersionSortRank(a.version, mode) - prismVersionSortRank(b.version, mode)
          : 0),
    );
    return out;
  }

  private renderAccountPage(): void {
    if (!cachedAccountView) {
      this.root.innerHTML = `<section class="pr-card"><div class="pr-empty">${esc(translateText('초기화 중…', this.lang))}</div></section>`;
      void import('./accountView.ts').then((mod) => {
        cachedAccountView = mod;
        if (this.pendingSettingsTab) {
          mod.setActiveSettingsTab(this.pendingSettingsTab);
          this.pendingSettingsTab = null;
        }
        if (this.view === 'account') this.render();
      });
      return;
    }
    if (this.pendingSettingsTab) {
      cachedAccountView.setActiveSettingsTab(this.pendingSettingsTab);
      this.pendingSettingsTab = null;
    }
    const curTab = cachedAccountView.getActiveSettingsTab();
    const needModels = curTab === 'models';
    const needSeats = curTab === 'account';
    cachedAccountView.renderAccountView({
      root: this.root,
      lang: this.lang,
      langLocked: this.langLocked,
      desktopZoom: getDesktopZoom(),
      zoomLocked: this.zoomLocked,
      cloudUser: this.cloudUser,
      authProviders: this.authProviders,
      cloudSyncing: this.cloudSyncing,
      cloudLastSyncAt: this.cloudLastSyncAt,
      editingAccountName: this.editingAccountName,
      libraryCount: this.library.length,
      allRecords: this.allRecords,
      userNicknames: this.userNicknames,
      userNicknameEntries: this.userNicknameEntries,
      accountNickPlatform: this.accountNickPlatform,
      primaryModel4p: this.primaryModel4p,
      primaryModel3p: this.primaryModel3p,
      libModelOrder4p: this.libModelOrder4p,
      libModelOrder3p: this.libModelOrder3p,
      statsOnlyMine: this.statsOnlyMine,
      availableAndroidUpdate: this.availableAndroidUpdate,
      nativeUpdateDownloadState: this.nativeUpdateDownloadState,
      modelOptions4p: needModels ? this.availableModelOptionsForMode('4p') : [],
      modelOptions3p: needModels ? this.availableModelOptionsForMode('3p') : [],
      seatSuggestions: needSeats ? this.collectPlatformSeatSuggestions() : [],
      setCloudUser: (u) => {
        this.cloudUser = u;
      },
      setEditingAccountName: (v) => {
        this.editingAccountName = v;
      },
      setPrimaryModels: (mode, v) => {
        if (mode === '3p') this.primaryModel3p = v;
        else this.primaryModel4p = v;
      },
      setLibModelOrder: (mode, v) => {
        if (mode === '3p') this.libModelOrder3p = v;
        else this.libModelOrder4p = v;
      },
      setAccountNickPlatform: (p) => {
        this.accountNickPlatform = p;
      },
      setAvailableAndroidUpdate: (info) => {
        this.availableAndroidUpdate = info;
      },
      onSyncNow: () => void this.runCloudSync(true),
      onGotoModels: () => this.switchView('models'),
      onSettingsTabChange: () => {
        this.modelError = '';
        cachedModelsView?.resetTransientModelViewState?.();
      },
      mountLocalModels: (slot) => this.renderModelManager(slot),
      onRoomReviewPrefsChanged: () => {
        if (this.parsedPaipu) this.autoSelectModel(true);
      },
      onLanguageChange: (next) => this.setAppLanguage(next),
      onLanguageLockChange: (locked) => this.setLanguageLocked(locked),
      onDesktopZoomChange: (scale) => {
        void setDesktopZoom(scale).then((applied) => {
          this.showToast(`화면 비율을 ${Math.round(applied * 100)}%로 변경했습니다.`);
          if (this.view === 'account') this.render();
        });
      },
      onZoomLockChange: (locked) => {
        this.zoomLocked = locked;
        setDesktopZoomLocked(locked);
        this.showToast(
          locked
            ? '화면 비율을 고정하고 상단바 크기 조절을 숨겼습니다.'
            : '상단바 화면 크기 조절을 다시 표시합니다.',
        );
      },
      onStatsOnlyMineChange: (onlyMine) => this.setGlobalStatsOnlyMine(onlyMine),
      onDefaultStatsModeChange: (pref) => {
        const nextMode = resolveDefaultStatsMode(pref, this.enrichedRows);
        this.anMode = nextMode;
        this.anModeUserPicked = false;
        this.anModelVersion = '';
        this.libPlayStyleMode = nextMode;
        this.libPlayStyleModeUserPicked = false;
      },
      onNicknamesChanged: (entries, autoEnableOnlyMine) => {
        this.userNicknameEntries = entries;
        this.userNicknames = getUserNicknames();
        if (autoEnableOnlyMine) this.setGlobalStatsOnlyMine(true);
        this.enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
        this.updateNavBadges();
      },
      onAccountButtonRefresh: () => this.updateAccountButton(),
      onShowUpdatePrompt: (info) => this.showAndroidUpdatePrompt(info),
      onConfirmAction: (title, message, confirmLabel) => this.confirmDelete(title, message, confirmLabel),
      onLocalBackupRestored: () => {
        void this.refreshData().then(() => this.render());
      },
      onFloatingBubbleToggle: (enabled) => this.handleFloatingBubbleToggle(enabled),
      onBindBubbleHelp: (btn) => this.bindBubbleHelpHoldButton(btn),
      canReturnToViewer: this.prevViewBeforeNav === 'viewer' && this.currentHistoryIdx > 0,
      onReturnToViewer: () => {
        if (this.currentHistoryIdx > 0) {
          window.history.back();
        } else if (this.activeViewerArgs) {
          const { review, focusSeat, roundIdx, stepIdx } = this.activeViewerArgs;
          void this.openReviewInViewer(review, focusSeat, { roundIdx, stepIdx });
        }
      },
      showToast: this.showToast,
      render: () => this.scheduleRender(),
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
      let chosenPayload: ReviewResultV1 | null = null;
      let chosenFocusSeat = 0;
      if (candidates.length > 0) {
        const prefModel = getPrimaryReviewModel(candidates[0].mode).toLowerCase();
        const chosen =
          (modelParam
            ? candidates.find((r) => r.model_version.toLowerCase() === modelParam)
            : undefined) ||
          (prefModel
            ? candidates.find((r) => r.model_version.toLowerCase() === prefModel)
            : undefined) ||
          candidates[0];
        chosenPayload = chosen.payload;
        chosenFocusSeat = chosen.focus_seat ?? 0;
      } else if (this.activeViewerArgs?.review?.paipu_id === revParam) {
        chosenPayload = this.activeViewerArgs.review;
        chosenFocusSeat = this.activeViewerArgs.focusSeat ?? 0;
      }
      if (!chosenPayload) {
        this.showToast('이 브라우저 로컬 저장소에 해당 복기 기록이 없습니다.');
        clearViewerUrlParamsSafe();
        return false;
      }
      const seat =
        seatParam !== null && /^\d+$/.test(seatParam)
          ? Number(seatParam)
          : chosenFocusSeat;
      const roundIdx =
        roundParam !== null && /^\d+$/.test(roundParam) ? Number(roundParam) : undefined;
      const stepIdx =
        stepParam !== null && /^\d+$/.test(stepParam) ? Number(stepParam) : undefined;

      await this.openReviewInViewer(chosenPayload, seat, { roundIdx, stepIdx }, { skipHistory });
      return true;
    } catch {
      return false;
    }
  }

  private async handlePopState(ev?: PopStateEvent): Promise<void> {
    const stIdx = ev?.state && typeof (ev.state as { idx?: unknown }).idx === 'number'
      ? Number((ev.state as { idx: number }).idx)
      : null;
    if (stIdx !== null && stIdx >= 0) {
      this.currentHistoryIdx = stIdx;
    } else {
      this.currentHistoryIdx = Math.max(0, this.currentHistoryIdx - 1);
    }
    const opened = await this.tryOpenReviewFromUrl(true);
    if (opened) {
      this.editorReturnViewerArgs = null;
      return;
    }
    if (this.view === 'play' && this.playOnReturnToEditor) {
      this.playOnReturnToEditor = false;
      this.livePlay?.destroyMatch();
      this.switchView('editor', { skipHistory: true, preserveEditorReturn: true });
      this.scenarioEditor?.openEditorCanvas();
      return;
    }
    if (this.view === 'editor' && this.editorReturnViewerArgs) {
      const saved = this.editorReturnViewerArgs;
      this.editorReturnViewerArgs = null;
      this.scenarioEditor?.unmount();
      await this.openReviewInViewer(saved.review, saved.focusSeat, {
        roundIdx: saved.roundIdx,
        stepIdx: saved.stepIdx,
      }, { skipHistory: true });
      return;
    }
    const target = viewFromLocation(window.location.pathname, window.location.hash);
    this.switchView(target, { skipHistory: true });
  }

  private dismissTopmostPopupForBack(): boolean {
    // 0. Floating bubble ? help toast popup
    const bubbleHelpToast = document.getElementById('pr-bubble-help-toast');
    if (bubbleHelpToast?.classList.contains('is-open')) {
      this.hideBubbleHelpPopup();
      return true;
    }
    // 1. Floating bubble first-run guide popover
    const bubbleTip = document.getElementById('pr-bubble-tip-pop');
    if (bubbleTip) {
      const okBtn = bubbleTip.querySelector<HTMLButtonElement>('#pr-bubble-tip-ok, #pr-bubble-tip-close');
      if (okBtn) okBtn.click();
      else bubbleTip.remove();
      return true;
    }
    // 2. App-level modal dialogs (update prompt, batch modal, etc.)
    const appModal = document.querySelector<HTMLElement>('.pr-modal-backdrop:not(.hidden)');
    if (appModal) {
      const closeBtn = appModal.querySelector<HTMLButtonElement>(
        '.pr-modal-close, [data-modal-close], button[aria-label*="닫기"], button[aria-label*="Close"]',
      );
      if (closeBtn) closeBtn.click();
      else appModal.remove();
      return true;
    }
    // 3. Viewer modals / floating popovers (overview, result, miai report, display settings, etc.)
    const viewerModal = document.querySelector<HTMLElement>(
      '.rv-ov-backdrop:not(.hidden), .rv-ratings-pop:not(.hidden), #rv-disp-pop:not(.hidden), #rv-miai-float-pop:not(.hidden), #rv-simple-ui-tip',
    );
    if (viewerModal) {
      const closeBtn = viewerModal.querySelector<HTMLButtonElement>(
        '.rv-ov-close, .rv-rpop-close, .rv-ui-tip-x, #rv-disp-close, #rv-miai-float-close, button[aria-label*="닫기"]',
      );
      if (closeBtn) closeBtn.click();
      else viewerModal.classList.add('hidden');
      return true;
    }
    return false;
  }

  private handleAndroidBack(): 'handled' | 'root' {
    if (this.dismissTopmostPopupForBack()) return 'handled';
    if (this.view === 'play' && this.livePlay?.exitImmersiveModeIfActive()) {
      return 'handled';
    }
    if (this.view === 'play' && this.playOnReturnToEditor) {
      this.playOnReturnToEditor = false;
      this.livePlay?.destroyMatch();
      this.livePlay?.unmount();
      this.switchView('editor', { preserveEditorReturn: true });
      this.scenarioEditor?.openEditorCanvas();
      return 'handled';
    }
    if (this.view === 'play' && this.playOnReturnViewerArgs) {
      const saved = this.playOnReturnViewerArgs;
      this.playOnReturnViewerArgs = null;
      this.livePlay?.unmount();
      void this.openReviewInViewer(saved.review, saved.focusSeat, {
        roundIdx: saved.roundIdx,
        stepIdx: saved.stepIdx,
      });
      return 'handled';
    }
    if (this.view === 'editor' && this.editorReturnViewerArgs) {
      const saved = this.editorReturnViewerArgs;
      this.editorReturnViewerArgs = null;
      this.scenarioEditor?.unmount();
      void this.openReviewInViewer(saved.review, saved.focusSeat, {
        roundIdx: saved.roundIdx,
        stepIdx: saved.stepIdx,
      });
      return 'handled';
    }
    if (this.currentHistoryIdx > 0) {
      window.history.back();
      return 'handled';
    }
    if (this.view === 'viewer') {
      this.switchView('library', { replaceHistory: true });
      return 'handled';
    }
    if (this.view !== 'review') {
      this.switchView('review', { replaceHistory: true });
      return 'handled';
    }
    return 'root';
  }

  private navigateBackFromViewer(): void {
    if (this.currentHistoryIdx > 0) {
      window.history.back();
      return;
    }
    this.switchView('library', { replaceHistory: true });
  }

  private showToast = (msg: string): void => {
    this.toastEl.textContent = translateText(msg, this.lang);
    this.toastEl.classList.remove('hidden');
    this.toastEl.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('show');
      this.toastEl.classList.add('hidden');
      this.toastTimer = null;
    }, 3200);
  };

  private scheduleRender(): void {
    if (this.renderRafId !== null) return;
    this.renderRafId = window.requestAnimationFrame(() => {
      this.renderRafId = null;
      this.render();
    });
  }

  private setAppLanguage(nextLang: AppLang): void {
    const norm = normalizeLang(nextLang);
    if (norm === this.lang) return;
    this.lang = norm;
    const seq = ++this.langSwitchSeq;
    setSavedLang(norm);
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
    applyShellI18n(this.lang, this.langLocked);
    document.title = translateText(titleForView(this.view), this.lang);
    this.updateAccountButton();
    this.updateBgReviewBanner();
    if (this.view === 'viewer' && this.activeViewerArgs) {
      window.setTimeout(() => {
        if (seq !== this.langSwitchSeq || this.view !== 'viewer' || !this.activeViewerArgs) return;
        const { review, focusSeat, roundIdx, stepIdx } = this.activeViewerArgs;
        void this.openReviewInViewer(review, focusSeat, { roundIdx, stepIdx });
      }, 60);
    } else if (this.view === 'quiz') {
      window.setTimeout(() => {
        if (seq !== this.langSwitchSeq || this.view !== 'quiz') return;
        void this.renderQuiz();
      }, 60);
    } else if (this.view === 'play') {
      this.livePlay?.render();
    } else {
      this.scheduleRender();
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
    document.getElementById('pr-open-feedback-btn')?.addEventListener('click', () => {
      openFeedbackModal({
        convertApiUrl: this.convertApiUrl,
        currentView: this.view,
        onToast: (msg) => this.showToast(msg),
      });
    });
    document.querySelectorAll<HTMLAnchorElement>('[data-legal-doc]').forEach((a) => {
      a.addEventListener('click', (e) => {
        if (!isAndroidNativeApp() && !isDesktopNativeApp()) return;
        const kind = a.dataset.legalDoc as 'privacy' | 'terms' | 'support' | undefined;
        if (!kind) return;
        e.preventDefault();
        void import('./legalModal.ts').then(({ openLegalModal }) => openLegalModal(kind));
      });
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

    initSystemThemeWatcher();
    initAiColors();
    const themeBtn = document.getElementById('pr-theme-btn');
    const sunIcon = document.getElementById('pr-icon-sun');
    const moonIcon = document.getElementById('pr-icon-moon');
    const syncThemeIcon = () => {
      const cur = resolveEffectiveTheme();
      sunIcon?.classList.toggle('hidden', cur !== 'dark');
      moonIcon?.classList.toggle('hidden', cur === 'dark');
      const pref = document.documentElement.dataset.themePref || cur;
      document.querySelectorAll<HTMLButtonElement>('[data-theme-pref]').forEach((b) => {
        const active = b.dataset.themePref === pref;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const desc = document.getElementById('pr-acct-theme-desc');
      if (desc) {
        const koDesc =
          pref === 'system'
            ? `기기 시스템 설정에 따라 자동으로 전환됩니다 (현재 ${cur === 'dark' ? '다크' : '라이트'} 모드).`
            : pref === 'dark'
              ? '항상 어두운 다크 테마로 표시합니다.'
              : '항상 밝은 라이트 테마로 표시합니다.';
        desc.textContent = translateText(koDesc, this.lang);
      }
    };
    syncThemeIcon();
    window.addEventListener('pr-theme-changed', syncThemeIcon);
    themeBtn?.addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme || resolveEffectiveTheme();
      const next = cur === 'dark' ? 'light' : 'dark';
      applyThemePref(next, true);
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
    const resolvedDefaultMode = resolveDefaultStatsMode(getDefaultStatsModePref(), this.enrichedRows);
    if (!this.anModeUserPicked) {
      if (this.anMode !== resolvedDefaultMode) this.anModelVersion = '';
      this.anMode = resolvedDefaultMode;
    } else {
      if (this.anMode === '3p' && cnt3p === 0 && cnt4p > 0) this.anMode = '4p';
      else if (this.anMode === '4p' && cnt4p === 0 && cnt3p > 0) this.anMode = '3p';
    }
    if (!this.libPlayStyleModeUserPicked) {
      this.libPlayStyleMode = resolvedDefaultMode;
    } else {
      if (this.libPlayStyleMode === '3p' && cnt3p === 0 && cnt4p > 0) this.libPlayStyleMode = '4p';
      else if (this.libPlayStyleMode === '4p' && cnt4p === 0 && cnt3p > 0) this.libPlayStyleMode = '3p';
    }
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
    for (const bm of this.readLocalBookmarks()) {
      out.add(`${bm.paipu_id}:${bm.round_idx}:${bm.step_idx}:${bm.seat_id}`);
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
    paipuIds?: Set<string>;
    includeTenpaiBreak?: boolean;
  }>): BlunderEntry[] {
    const effPaipuId = overrides?.paipuId ?? this.quizPaipuFilter;
    const effPaipuIds =
      overrides?.paipuIds !== undefined
        ? overrides.paipuIds
        : overrides?.paipuId === 'all'
          ? undefined
          : this.quizSelectedPaipuIds.size > 0
            ? this.quizSelectedPaipuIds
            : undefined;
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
      paipuId: effPaipuId,
      paipuIds: effPaipuIds,
      includeTenpaiBreak: overrides?.includeTenpaiBreak ?? this.quizIncludeTenpaiBreak,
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
    alignHorizontalScrollContainer(document.querySelector<HTMLElement>('.pr-nav-seg'), { pad: 14 });
    alignHorizontalScrollContainer(document.querySelector<HTMLElement>('.pr-lang-seg'), { pad: 8 });
    this.updateAccountButton();
  }

  private availableRunTargets(explicitMode?: GameMode): ModelRunTarget[] {
    const compat = explicitMode
      ? this.models.filter((m) => m.mode === explicitMode)
      : this.compatibleModels();
    const targets: ModelRunTarget[] = [];
    const seen = new Set<string>();
    for (const m of compat) {
      if (m.engine === 'prism') {
        const key = `${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const meta = formatPrismPickerMeta(m.version, m.mode);
        targets.push({
          key,
          model: m,
          modelVersion: m.version,
          title: meta.name,
          subtitle: meta.subtitle,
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
      } else if (m.engine === 'custom') {
        const key = `${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push({
          key,
          model: m,
          modelVersion: m.version,
          title: m.label,
          subtitle: m.description || `커스텀 ONNX AI (${m.mode.toUpperCase()})`,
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
    const engineOrder = (e: string) => (e === 'miai' ? 0 : e === 'pxr' ? 1 : e === 'prism' ? 2 : 3);
    targets.sort(
      (a, b) =>
        engineOrder(a.model.engine) - engineOrder(b.model.engine) ||
        (a.model.engine === 'prism' && b.model.engine === 'prism'
          ? prismVersionSortRank(a.modelVersion, a.model.mode) -
            prismVersionSortRank(b.modelVersion, b.model.mode)
          : 0),
    );
    return targets;
  }

  private autoSelectModel(reapplyForPaipu = false): void {
    const targets = this.availableRunTargets();
    const validKeys = new Set(targets.map((t) => t.key));
    for (const k of Array.from(this.selectedTargetKeys)) {
      if (!validKeys.has(k)) this.selectedTargetKeys.delete(k);
    }

    const curMode: '4p' | '3p' = this.parsedPaipu?.mode ?? '4p';
    const recBot = recommendedMiaiBotForPaipu(this.parsedPaipu, this.selectedSeatsMode);
    const recPrismStyle = recommendedPrismV4StyleForPaipu(this.parsedPaipu, this.selectedSeatsMode);
    const preferredMiai =
      targets.find((t) => t.model.engine === 'miai' && t.bot === recBot) ||
      targets.find((t) => t.model.engine === 'miai' && t.bot === 'B') ||
      targets.find((t) => t.model.engine === 'miai' && t.bot === 'H');
    const isPrismV4Target = (t?: ModelRunTarget) =>
      Boolean(t && t.model.engine === 'prism' && t.modelVersion.toLowerCase().includes('v4'));
    const preferredPrism =
      (curMode === '4p'
        ? targets.find(
            (t) =>
              t.model.engine === 'prism' &&
              t.modelVersion.toLowerCase() === `epsilon-prism-v4-${recPrismStyle}`,
          ) ||
          targets.find(
            (t) =>
              t.model.engine === 'prism' &&
              t.modelVersion.toLowerCase() === 'epsilon-prism-v4-balance',
          ) ||
          targets.find((t) => isPrismV4Target(t))
        : undefined) || targets.find((t) => t.model.engine === 'prism');

    const validSaved = this.parsedPaipu
      ? this.resolveSavedTargetKeysForMode(curMode, targets)
      : [
          ...this.resolveSavedTargetKeysForMode('4p', targets),
          ...this.resolveSavedTargetKeysForMode('3p', targets),
        ];

    // 1. Respect user's saved multi-model combination for this mode,
    //    while dynamically swapping a single Miai bot or single Prism v4 style to match the loaded paipu's game/room setting.
    if (validSaved.length > 0) {
      if (reapplyForPaipu || this.selectedTargetKeys.size === 0) {
        this.selectedTargetKeys.clear();
        const targetByKey = new Map(targets.map((t) => [t.key, t]));
        const savedMiaiKeys = validSaved.filter((k) => targetByKey.get(k)?.model.engine === 'miai');
        const savedPrismV4Keys = validSaved.filter((k) => isPrismV4Target(targetByKey.get(k)));
        for (const k of validSaved) {
          if (
            reapplyForPaipu &&
            this.parsedPaipu &&
            preferredMiai &&
            savedMiaiKeys.length === 1 &&
            k === savedMiaiKeys[0]
          ) {
            this.selectedTargetKeys.add(preferredMiai.key);
          } else if (
            reapplyForPaipu &&
            this.parsedPaipu &&
            preferredPrism &&
            isPrismV4Target(preferredPrism) &&
            savedPrismV4Keys.length === 1 &&
            k === savedPrismV4Keys[0]
          ) {
            this.selectedTargetKeys.add(preferredPrism.key);
          } else {
            this.selectedTargetKeys.add(k);
          }
        }
      }
      return;
    }

    // 2. Otherwise apply user's configured primary review model for this mode,
    //    or stock default combo: Miai (room/platform-matched 1 bot) + PxR + Prism (v4 room-matched).
    if (reapplyForPaipu || this.selectedTargetKeys.size === 0) {
      if (targets.length === 0) return;
      this.selectedTargetKeys.clear();
      const configuredPrimary = getPrimaryReviewModel(curMode).toLowerCase();
      const configuredTarget = configuredPrimary
        ? targets.find((t) => t.modelVersion.toLowerCase() === configuredPrimary)
        : undefined;
      if (configuredTarget) {
        this.selectedTargetKeys.add(configuredTarget.key);
      } else {
        const pxr = targets.find((t) => t.model.engine === 'pxr');
        if ((!isNativeApp() || isMobileDevice()) && preferredPrism) {
          this.selectedTargetKeys.add(preferredPrism.key);
        } else {
          if (preferredMiai) this.selectedTargetKeys.add(preferredMiai.key);
          if (pxr) this.selectedTargetKeys.add(pxr.key);
          if (preferredPrism) this.selectedTargetKeys.add(preferredPrism.key);
        }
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
        window.history.replaceState({ view: v, idx: this.currentHistoryIdx }, '', targetPath);
      } else {
        this.currentHistoryIdx += 1;
        window.history.pushState({ view: v, idx: this.currentHistoryIdx }, '', targetPath);
      }
    } catch {
      // ignore history errors in restricted WebViews
    }
  }

  private switchView(
    v: AppView,
    opts?: { skipHistory?: boolean; replaceHistory?: boolean; preserveEditorReturn?: boolean },
  ): void {
    // Route legacy 'models' view seamlessly into Settings -> '로컬 모델' sub-tab
    if (v === 'models') {
      if (cachedAccountView) {
        cachedAccountView.setActiveSettingsTab('local_models');
        this.pendingSettingsTab = null;
      } else {
        this.pendingSettingsTab = 'local_models';
      }
      v = 'account';
    }
    const prevView = this.view;
    if (prevView !== v) {
      this.prevViewBeforeNav = prevView;
      // Auto-clear transient view warnings/errors when navigating away to another tab
      this.modelError = '';
      this.runError = '';
      cachedModelsView?.resetTransientModelViewState?.();
    }
    if (this.view === 'play' && v !== 'play') {
      this.livePlay?.unmount();
    }
    if (this.view === 'editor' && v !== 'editor') {
      this.scenarioEditor?.unmount();
    }
    if (!opts?.preserveEditorReturn && (v !== 'editor' || prevView !== 'viewer')) {
      this.editorReturnViewerArgs = null;
    }
    if ((this.view === 'viewer' || this.view === 'quiz') && v !== this.view) {
      detachActiveViewerIfLoaded();
      if (opts?.skipHistory) {
        clearViewerUrlParamsSafe();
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
    const showRunning = this.running && this.view !== 'review';
    const done = !this.running ? this.completedBgReview : null;
    const curTarget = this.batchTargets[this.batchIndex];
    renderBackgroundReviewBanner({
      lang: this.lang,
      showRunning,
      pct: showRunning ? this.computeReviewPct() : 0,
      title: curTarget ? curTarget.title : 'AI 복기',
      batchTxt:
        this.batchTargets.length > 1
          ? ` (${Math.min(this.batchIndex + 1, this.batchTargets.length)}/${this.batchTargets.length})`
          : '',
      detail: this.progress?.detail || '백그라운드 분석 중…',
      done,
      onViewProgress: () => this.switchView('review'),
      onOpenDone: () => {
        const item = this.completedBgReview;
        this.completedBgReview = null;
        this.updateBgReviewBanner();
        if (item) void this.openReviewInViewer(item.result, item.focusSeat);
      },
      onDismissDone: () => {
        this.completedBgReview = null;
        this.updateBgReviewBanner();
      },
    });
  }

  private render(): void {
    if (this.renderRafId !== null) {
      window.cancelAnimationFrame(this.renderRafId);
      this.renderRafId = null;
    }
    const prevHScrolls = captureHorizontalScrollMap(this.root);
    try {
      this.updateNavBadges();
      if (this.view === 'review') this.renderReviewLauncher();
      else if (this.view === 'editor') {
        this.renderScenarioEditor();
        return;
      } else if (this.view === 'models') this.renderModelManager();
      else if (this.view === 'library') this.renderLibrary();
      else if (this.view === 'analytics') this.renderAnalytics();
      else if (this.view === 'blunders') this.renderBlunders();
      else if (this.view === 'quiz') {
        void this.renderQuiz().then(() => {
          if (this.view === 'quiz') restoreHorizontalScrollMap(this.root, prevHScrolls);
        });
        return;
      } else if (this.view === 'play') {
        this.renderLivePlay();
        return;
      } else if (this.view === 'account') this.renderAccountPage();
      translateDomTree(this.root, this.lang);
      restoreHorizontalScrollMap(this.root, prevHScrolls);
    } catch (err) {
      console.error('[paipu-review] render error:', err);
    }
  }

  private async ensureLivePlayController(): Promise<LivePlayController> {
    if (this.livePlay) return this.livePlay;
    const { LivePlayController: Ctor } = await import('./playView.ts');
    if (!this.livePlay) {
      this.livePlay = new Ctor({
        getModels: () => this.models,
        getPlayerName: () => resolveEffectivePlayerName(this.cloudUser?.displayName),
        onGoToModels: () => this.switchView('models'),
        onOpenPaipuForReview: (paipu, humanSeat, opts) => {
          this.parsedPaipu = paipu;
          this.midGameReviewPaipuId = opts?.midGameReturn ? paipu.paipu_id : null;
          this.paipuError = '';
          this.selectedSeatsMode = humanSeat;
          this.focusSeat = humanSeat;
          if (opts?.modelVersions && opts.modelVersions.length > 0) {
            const wantSet = new Set(opts.modelVersions.map((v) => v.toLowerCase()));
            const avail = this.availableRunTargets(paipu.mode);
            const matched = avail.filter((t) => wantSet.has(t.modelVersion.toLowerCase()));
            if (matched.length > 0) {
              this.selectedTargetKeys = new Set(matched.map((t) => t.key));
            } else {
              this.autoSelectModel(true);
            }
          } else {
            this.autoSelectModel(true);
          }
          this.switchView('review');
          if (opts?.autoStart && this.selectedTargetKeys.size > 0) {
            void this.startLocalReview();
          } else if (opts?.midGameReturn) {
            this.showToast('진행 중인 대국 패보를 불러왔습니다. 복기 후 상단에서 대국으로 복귀할 수 있습니다.');
          } else {
            this.showToast('대국 패보를 불러왔습니다. 복기할 모델을 선택해 시작하세요.');
          }
        },
        onOpenRawPaipuViewer: (paipu, humanSeat) => {
          this.activeRawPaipu = paipu;
          void this.openReviewInViewer(buildRawPaipuReview(paipu), humanSeat);
        },
        onOpenInEditor: (req) => {
          void this.openScenarioEditorWithEvents(req);
        },
        showToast: this.showToast,
        onReturnToViewerFromPlayOn: () => {
          if (this.playOnReturnToEditor) {
            this.playOnReturnToEditor = false;
            this.switchView('editor', { preserveEditorReturn: true });
            this.scenarioEditor?.openEditorCanvas();
            return;
          }
          const saved = this.playOnReturnViewerArgs ?? this.activeViewerArgs;
          this.playOnReturnViewerArgs = null;
          if (saved) {
            void this.openReviewInViewer(saved.review, saved.focusSeat, {
              roundIdx: saved.roundIdx,
              stepIdx: saved.stepIdx,
            });
          } else {
            this.switchView('library');
          }
        },
      });
    }
    return this.livePlay;
  }

  private installViewerLivePlayBridge(): void {
    const win = window as unknown as {
      __paipuCanReturnToLiveMatch?: () => boolean;
      __paipuReturnToLiveMatch?: () => void;
      __paipuStartAiReviewFromRaw?: (seat?: number, roundIdx?: number, stepIdx?: number) => void;
      __paipuPlayFromPosition?: (req: {
        mode: '3p' | '4p';
        events: unknown[];
        stepIdx?: number;
        editStepIdx?: number;
        seatNames?: string[];
        humanSeat?: number;
        edits?: Record<string, unknown>;
      }) => void;
      __paipuOpenInEditor?: (req: {
        mode: '3p' | '4p';
        roundType?: number;
        events: unknown[];
        stepIdx?: number;
        heroSeat?: number;
        seatNames?: string[];
        edits?: Record<string, unknown>;
        sourceLabel?: string;
      }) => void;
    };
    win.__paipuCanReturnToLiveMatch = () => {
      if (!this.livePlay?.hasActiveMatch()) return false;
      if (!this.midGameReviewPaipuId) return false;
      return this.activeViewerArgs?.review?.paipu_id === this.midGameReviewPaipuId;
    };
    win.__paipuReturnToLiveMatch = () => {
      if (!this.livePlay?.hasActiveMatch()) return;
      this.midGameReviewPaipuId = null;
      this.switchView('play');
      this.livePlay.resumeFromMidGameReview();
    };
    win.__paipuStartAiReviewFromRaw = (seat?: number, roundIdx?: number, stepIdx?: number) => {
      void (async () => {
        const curRev = this.activeViewerArgs?.review;
        const paipu: ParsedPaipu | null =
          this.activeRawPaipu && (!curRev || this.activeRawPaipu.paipu_id === curRev.paipu_id)
            ? this.activeRawPaipu
            : curRev && isRawPaipuReview(curRev)
              ? {
                  paipu_id: curRev.paipu_id,
                  source_name: curRev.source_name || curRev.paipu_id,
                  paipu_url: curRev.paipu_url,
                  mode: curRev.mode,
                  round_type: curRev.round_type,
                  seats: curRev.seats,
                  events: curRev.rounds.flatMap((r) => r.events),
                  rounds: curRev.rounds.map((r) => {
                    const { decisions: _omit, ...rest } = r;
                    return rest;
                  }),
                }
              : null;
        if (!paipu) {
          this.showToast('복기할 패보 데이터를 찾지 못했습니다.');
          return;
        }
        if (this.models.length === 0) {
          try {
            this.models = await listStoredModels();
          } catch {
            // ignore
          }
        }
        const focusSeat = Math.max(0, Math.min(paipu.seats.length - 1, Number(seat ?? this.activeViewerArgs?.focusSeat ?? 0)));
        this.parsedPaipu = paipu;
        this.paipuError = '';
        this.selectedSeatsMode = focusSeat;
        this.focusSeat = focusSeat;
        this.autoSelectModel(true);
        if (this.selectedTargetKeys.size === 0) {
          const avail = this.availableRunTargets(paipu.mode);
          if (avail.length > 0) this.selectedTargetKeys.add(avail[0].key);
        }
        if (this.selectedTargetKeys.size === 0) {
          this.showToast(`설치된 ${paipu.mode === '3p' ? '3마' : '4마'} 로컬 AI 모델이 없습니다. 설정 > 로컬 모델 관리에서 먼저 설치해 주세요.`);
          return;
        }
        this.pendingRawReviewJump = {
          paipuId: paipu.paipu_id,
          roundIdx: Math.max(0, Number(roundIdx ?? 0)),
          stepIdx: Math.max(0, Number(stepIdx ?? 0)),
        };
        // Stay right inside the paipu viewer with live progress bar and auto-upgrade to MAKA review on finish!
        this.showToast('전체 국 AI 복기를 시작합니다. 완료되면 현재 패보 화면에 바로 표시됩니다.');
        void this.startLocalReview();
      })();
    };
    win.__paipuPlayFromPosition = (req) => {
      void (async () => {
        try {
          const mode: '3p' | '4p' = req.mode === '3p' ? '3p' : '4p';
          const pnum: 3 | 4 = mode === '3p' ? 3 : 4;
          const humanSeat = Math.max(0, Math.min(pnum - 1, Number(req.humanSeat ?? 0)));
          const rawEvents = Array.isArray(req.events) ? req.events : [];
          if (!rawEvents.length) {
            this.showToast('이어 칠 국면 이벤트가 비어 있습니다.');
            return;
          }
          let playEvents = rawEvents as import('../engines/types.ts').MjaiEvent[];
          const hadBoardEdits = Boolean(
            req.edits && Object.keys(req.edits).length > 0 && typeof (req.editStepIdx ?? req.stepIdx) === 'number',
          );
          if (hadBoardEdits) {
            const { mutateEventsForBoardEdit } = await import('../engines/boardEdit.ts');
            const mutated = mutateEventsForBoardEdit(playEvents, {
              seat: humanSeat,
              stepIdx: Number(req.editStepIdx ?? req.stepIdx),
              edits: req.edits!,
              pnum,
            });
            playEvents = mutated.prefix;
          } else if (typeof req.stepIdx === 'number') {
            playEvents = playEvents.slice(0, Math.min(playEvents.length, req.stepIdx + 1));
          }
          const prefEngine = getPlayOnEnginePref();
          const curRev = this.activeViewerArgs?.review;
          const roomMiaiBot = resolveEffectiveMiaiBotForPaipu(
            curRev
              ? {
                  mode,
                  paipu_id: curRev.paipu_id,
                  paipu_url: curRev.paipu_url,
                  source_name: curRev.source_name ?? '',
                }
              : null,
          ).bot;
          if (this.activeViewerArgs) {
            const cur = this.activeViewerArgs;
            const liveUrl = new URLSearchParams(window.location.search);
            const rParam = liveUrl.get('round');
            const sParam = liveUrl.get('step');
            this.playOnReturnViewerArgs = {
              review: cur.review,
              focusSeat: humanSeat,
              roundIdx: rParam != null ? Number(rParam) : cur.roundIdx,
              stepIdx: sParam != null ? Number(sParam) : cur.stepIdx,
            };
          }
          this.playOnReturnToEditor = false;
          this.switchView('play');
          const ctrl = await this.ensureLivePlayController();
          ctrl.mount(this.root);
          await ctrl.startFromReplayPosition({
            mode,
            events: playEvents,
            seatNames: Array.isArray(req.seatNames) ? req.seatNames : [],
            humanSeat,
            matchLength: 'single',
            preferredEngine: prefEngine,
            preferredMiaiBot: roomMiaiBot,
            reviewModelVersion: curRev?.model_version,
            shuffleHiddenOpponents: hadBoardEdits,
            playOnOrigin: 'viewer',
            reviewStartStep: hadBoardEdits ? playEvents.length : 0,
          });
        } catch (err) {
          this.showToast(`이어 치기 준비 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    };
    win.__paipuOpenInEditor = (req) => {
      void (async () => {
        try {
          const mode: GameMode = req.mode === '3p' ? '3p' : '4p';
          const pnum: 3 | 4 = mode === '3p' ? 3 : 4;
          const heroSeat = Math.max(0, Math.min(pnum - 1, Number(req.heroSeat ?? 0)));
          let evs = (Array.isArray(req.events) ? req.events : []) as MjaiEvent[];
          let stepIdx = typeof req.stepIdx === 'number' ? req.stepIdx : evs.length;
          if (!evs.length) {
            this.showToast('편집기로 불러올 국면 이벤트가 없습니다.');
            return;
          }
          if (req.edits && Object.keys(req.edits).length > 0) {
            const { mutateEventsForBoardEdit } = await import('../engines/boardEdit.ts');
            const mutated = mutateEventsForBoardEdit(evs, {
              seat: heroSeat,
              stepIdx,
              edits: req.edits,
              pnum,
            });
            evs = mutated.prefix;
            stepIdx = evs.length;
          }
          const rt: 1 | 2 | 3 = req.roundType === 1 || req.roundType === 2 ? req.roundType : 3;
          if (this.activeViewerArgs) {
            const cur = this.activeViewerArgs;
            const liveUrl = new URLSearchParams(window.location.search);
            const rParam = liveUrl.get('round');
            const sParam = liveUrl.get('step');
            const reqRoundIdx = (req as { roundIdx?: number }).roundIdx;
            const reqStepIdx = typeof req.stepIdx === 'number' ? req.stepIdx : undefined;
            this.editorReturnViewerArgs = {
              review: cur.review,
              focusSeat: heroSeat,
              roundIdx: typeof reqRoundIdx === 'number' ? reqRoundIdx : (rParam != null ? Number(rParam) : cur.roundIdx),
              stepIdx: typeof reqStepIdx === 'number' ? reqStepIdx : (sParam != null ? Number(sParam) : cur.stepIdx),
            };
          }
          await this.openScenarioEditorWithEvents({
            mode,
            roundType: rt,
            events: evs,
            stepIdx,
            heroSeat,
            seatNames: Array.isArray(req.seatNames) ? req.seatNames : [],
            sourceLabel: req.sourceLabel,
            preserveEditorReturn: Boolean(this.editorReturnViewerArgs),
          });
        } catch (err) {
          this.showToast(`국면 편집기 열기 실패: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    };
  }

  private async ensureScenarioEditorController(): Promise<import('./scenarioEditorView.ts').ScenarioEditorController> {
    if (this.scenarioEditor) return this.scenarioEditor;
    const { ScenarioEditorController } = await import('./scenarioEditorView.ts');
    if (!this.scenarioEditor) {
      this.scenarioEditor = new ScenarioEditorController({
        getModels: () => this.models,
        getPlayerName: () => resolveEffectivePlayerName(this.cloudUser?.displayName),
        onSwitchToPaipuReview: () => this.switchView('review'),
        onGoToModels: () => this.switchView('models'),
        canReturnToViewer: () => Boolean(this.editorReturnViewerArgs),
        onReturnToViewer: () => {
          const saved = this.editorReturnViewerArgs ?? this.activeViewerArgs;
          this.editorReturnViewerArgs = null;
          if (saved) {
            void this.openReviewInViewer(saved.review, saved.focusSeat, {
              roundIdx: saved.roundIdx,
              stepIdx: saved.stepIdx,
            });
          } else {
            this.switchView('library');
          }
        },
        onPlayFromScenario: (req) => {
          void (async () => {
            try {
              const prefEngine = getPlayOnEnginePref();
              this.playOnReturnToEditor = true;
              this.switchView('play', { preserveEditorReturn: true });
              const ctrl = await this.ensureLivePlayController();
              ctrl.mount(this.root);
              await ctrl.startFromReplayPosition({
                mode: req.mode,
                events: req.events,
                seatNames: req.seatNames,
                humanSeat: req.humanSeat,
                matchLength: req.roundType === 2 ? 'east' : req.roundType === 1 ? 'single' : 'south',
                preferredEngine: prefEngine,
                shuffleHiddenOpponents: req.shuffleHiddenOpponents,
                playOnOrigin: 'editor',
                reviewStartStep: req.reviewStartStep,
              });
            } catch (err) {
              this.playOnReturnToEditor = false;
              this.showToast(`이어 치기 시작 실패: ${err instanceof Error ? err.message : String(err)}`);
            }
          })();
        },
        onOpenInViewer: (primary, companions, focusSeat) => {
          const decStep = primary.rounds[0]?.decisions[0]?.step_idx;
          void this.openReviewInViewer(
            primary,
            focusSeat,
            { roundIdx: 0, stepIdx: decStep },
            { extraCompanions: companions },
          );
        },
        onSaveToLibrary: async (reviews, focusSeat) => {
          for (const rev of reviews) {
            await saveReviewToLibrary(rev, { focusSeat, sourceName: rev.source_name });
          }
          await this.refreshData();
        },
        showToast: this.showToast,
      });
    }
    return this.scenarioEditor;
  }

  private async openScenarioEditorWithEvents(req: {
    mode: GameMode;
    roundType?: 1 | 2 | 3;
    events: MjaiEvent[];
    stepIdx?: number;
    heroSeat?: number;
    seatNames?: string[];
    sourceLabel?: string;
    preserveEditorReturn?: boolean;
  }): Promise<void> {
    this.switchView('editor', { preserveEditorReturn: Boolean(req.preserveEditorReturn) });
    const ctrl = await this.ensureScenarioEditorController();
    ctrl.loadFromEvents(req);
    if (this.view === 'editor') {
      ctrl.mount(this.root);
    }
  }

  private renderScenarioEditor(): void {
    if (this.scenarioEditor) {
      this.scenarioEditor.mount(this.root);
      return;
    }
    this.root.innerHTML = `<section class="pr-card pr-play-loading"><div class="pr-spinner" aria-hidden="true"></div><h3>${esc(translateText('국면 제작기 준비 중', this.lang))}</h3></section>`;
    void this.ensureScenarioEditorController().then((ctrl) => {
      if (this.view === 'editor') {
        ctrl.mount(this.root);
      }
    });
  }

  private renderLivePlay(): void {
    if (this.livePlay) {
      this.livePlay.mount(this.root);
      return;
    }
    this.root.innerHTML = `<section class="pr-card pr-play-loading"><div class="pr-spinner" aria-hidden="true"></div><h3>${esc(translateText('AI 대국 테이블 준비 중', this.lang))}</h3></section>`;
    void this.ensureLivePlayController().then((ctrl) => {
      if (this.view === 'play') {
        ctrl.mount(this.root);
      }
    });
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

    const detectedPreviewRoom = this.parsedPaipu
      ? detectPaipuPlatformAndRoom(this.parsedPaipu)
      : null;
    const previewRoomPillHtml = detectedPreviewRoom?.platformLabel
      ? `<span class="pr-pill is-room">${esc(
          detectedPreviewRoom.roomLabel
            ? `${detectedPreviewRoom.platformLabel} · ${detectedPreviewRoom.roomLabel}`
            : detectedPreviewRoom.platformLabel,
        )}</span>`
      : '';
    const previewHtml = this.parsedPaipu
      ? `
        <div class="pr-paipu-preview">
          <div class="pr-paipu-meta">
            <span class="pr-pill is-${this.parsedPaipu.mode}">${this.parsedPaipu.mode === '3p' ? '3인마작' : '4인마작'}</span>
            <span class="pr-pill">${this.parsedPaipu.round_type === 2 ? '동풍전' : '반장전'}</span>
            ${previewRoomPillHtml}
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
          <details class="pr-nick-collapse">
            <summary class="pr-nick-collapse-sum">
              <span>등록 닉네임${this.userNicknameEntries.length > 0 ? ` (${this.userNicknameEntries.length})` : ''}</span>
              <span class="pr-muted" style="font-size:0.75rem">${this.userNicknameEntries.length > 0 ? this.userNicknameEntries.slice(0, 3).map((e) => esc(e.name)).join(', ') : '등록 시 자동 선택'}</span>
            </summary>
            <div class="pr-nick-inline">
              ${
                this.userNicknameEntries.length > 0
                  ? this.userNicknameEntries
                      .map(
                        (e) =>
                          `<span class="pr-nick-chip is-compact">${e.platform !== 'all' ? `<span class="pr-nick-plat-mini">${esc(NICKNAME_PLATFORM_LABELS[e.platform])}</span>` : ''}${esc(e.name)}<button type="button" data-review-del-nick="${esc(e.name)}" data-review-del-plat="${e.platform}" aria-label="삭제">×</button></span>`,
                      )
                      .join('')
                  : ''
              }
              <div class="pr-nick-inline-add">
                <input type="text" id="pr-review-nick-input" class="pr-input pr-input-xs" placeholder="${esc(previewPlatform !== 'local' ? `${PLATFORM_LABELS[previewPlatform]} 닉네임 추가` : '부계·타 플랫폼 닉네임 추가')}" />
                <button type="button" class="pr-btn pr-btn-sm" id="pr-review-nick-add">추가</button>
                <button type="button" class="pr-btn pr-btn-sm" id="pr-review-goto-account">계정 설정</button>
              </div>
            </div>
          </details>
        </div>
      `
      : '';

    const splitTargetMeta = (t: (typeof targets)[number]) => {
      const mv = String(t.modelVersion || '').toLowerCase();
      if (mv.includes('prism') || t.model.engine === 'prism') {
        const pm = formatPrismPickerMeta(t.modelVersion, t.model.mode);
        return { name: pm.name, tag: pm.tag, legacy: pm.legacy };
      }
      if (mv.startsWith('pxr')) {
        return { name: 'PxR', tag: 'RiichiLab + 자가학습', legacy: false };
      }
      const parts = String(t.title || '').split('·').map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        return { name: parts[0], tag: parts.slice(1).join(' · '), legacy: false };
      }
      return { name: t.title, tag: '', legacy: false };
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
          class="pr-model-pick-card ${sel ? 'is-selected' : ''} ${doneRec ? 'is-already-done' : ''}${meta.legacy ? ' is-legacy' : ''}"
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
            ${meta.tag ? `<div class="pr-model-pick-tag${meta.legacy ? ' is-legacy' : ''}">${esc(meta.tag)}</div>` : ''}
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

    const miaiExtraHtml =
      hasSelectedMiai && !isNativeMikiriAvailable()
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
      if (isDesktopNativeApp()) {
        return '';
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
              isNativeApp()
                ? '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하거나 앱을 잠시 내려두셔도 복기가 멈추지 않습니다.'
                : '다른 탭(복기 기록 · 퀴즈 · AI 대국 등)을 이용하셔도 복기가 멈추지 않습니다.'
            }</span>
            ${
              !isNativeApp()
                ? '<div class="pr-web-speed-hint">웹은 앱에 비해 느립니다. 상단에서 앱을 다운로드하시면 더 빠르게 복기 가능합니다.</div>'
                : ''
            }
            ${notifRowHtml}
          </div>
        </div>
      `
      : '';

    const msStoreUrl = String(import.meta.env.VITE_MS_STORE_URL || '').trim();
    const playStoreUrl = String(import.meta.env.VITE_PLAY_STORE_URL || '').trim();
    const winPrimaryHref = msStoreUrl || releaseHref(this.webAppDownloads.windowsUrl, 'windows');
    const winPrimaryLabel = msStoreUrl ? 'Microsoft Store' : 'Windows 앱 받기';
    const macPrimaryHref = releaseHref(this.webAppDownloads.macosUrl, 'macos');
    const linuxPrimaryHref = releaseHref(this.webAppDownloads.linuxUrl, 'linux');
    const androidPrimaryHref = playStoreUrl || releaseHref(this.webAppDownloads.androidUrl, 'android');
    const androidPrimaryLabel = playStoreUrl ? 'Google Play' : 'Android 앱 받기';

    const showWebDownloadBadges = !isNativeApp() && !isRunningStandalonePwa();
    const uaStr = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
    const isMobileAndroidWeb = showWebDownloadBadges && /Android/i.test(uaStr);
    const isMobileIosWeb = showWebDownloadBadges && isIosDevice();
    const isDesktopMacWeb =
      showWebDownloadBadges && !isMobileIosWeb && !isMobileAndroidWeb && /Macintosh|Mac OS X/i.test(uaStr);
    const isDesktopLinuxWeb =
      showWebDownloadBadges && !isMobileIosWeb && !isMobileAndroidWeb && /Linux/i.test(uaStr);
    const isDesktopWinWeb =
      showWebDownloadBadges && !isMobileIosWeb && !isMobileAndroidWeb && !isDesktopMacWeb && !isDesktopLinuxWeb;
    const dlBadgesPlatCls = isMobileAndroidWeb
      ? ' is-mobile-android'
      : isMobileIosWeb
        ? ' is-mobile-ios'
        : '';

    type DlPlatformId = 'windows' | 'android' | 'macos' | 'linux' | 'ios';
    const primaryOsId: DlPlatformId = isMobileAndroidWeb
      ? 'android'
      : isMobileIosWeb
        ? 'ios'
        : isDesktopMacWeb
          ? 'macos'
          : isDesktopLinuxWeb
            ? 'linux'
            : 'windows';

    const dlPlatforms: Array<{
      id: DlPlatformId;
      iconCls: string;
      svg: string;
      label: string;
      ver: string;
      href?: string;
      btnId?: string;
      title: string;
      helpId?: string;
      helpTitle?: string;
      helpAria?: string;
    }> = [
      {
        id: 'windows',
        iconCls: 'is-windows',
        svg: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 5.55 10.35 4.5v7.05H3V5.55Zm0 12.9 7.35 1.05v-7H3v5.95Zm8.25 1.18L21 21v-8.45h-9.75v7.08Zm0-15.26v7.18H21V3l-9.75 1.37Z"/></svg>',
        label: winPrimaryLabel,
        ver: !msStoreUrl ? this.webAppDownloads.windowsVer : '',
        href: winPrimaryHref,
        title: msStoreUrl ? 'Microsoft Store에서 바로 설치해요' : 'Windows 설치 파일을 내려받아요',
        helpId: !msStoreUrl ? 'pr-win-smartscreen-help' : undefined,
        helpTitle: '다운로드 경고가 뜰 때 해결 방법',
        helpAria: 'Windows 다운로드 경고 안내',
      },
      {
        id: 'android',
        iconCls: 'is-android',
        svg: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.6 9.48 19.44 6.3a.38.38 0 0 0-.14-.52.38.38 0 0 0-.52.14l-1.88 3.24a11.46 11.46 0 0 0-9.8 0L5.22 5.92a.38.38 0 0 0-.52-.14.38.38 0 0 0-.14.52L6.4 9.48A10.8 10.8 0 0 0 1 18.5h22a10.8 10.8 0 0 0-5.4-9.02ZM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z"/></svg>',
        label: androidPrimaryLabel,
        ver: !playStoreUrl ? this.webAppDownloads.androidVer : '',
        href: androidPrimaryHref,
        title: playStoreUrl ? 'Google Play에서 바로 설치해요' : 'Android 설치 파일을 내려받아요',
      },
      {
        id: 'macos',
        iconCls: 'is-macos',
        svg: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83ZM15.97 6.33c.68-.82 1.14-1.97 1.01-3.11-.98.04-2.16.65-2.86 1.47-.62.72-1.17 1.89-1.02 3.01 1.09.08 2.2-.55 2.87-1.37Z"/></svg>',
        label: 'macOS 앱 받기',
        ver: this.webAppDownloads.macosVer,
        href: macPrimaryHref,
        title: 'Apple Silicon과 Intel Mac 모두 지원하는 설치 파일을 내려받아요',
        helpId: 'pr-macos-gatekeeper-help',
        helpTitle: 'macOS에서 앱이 열리지 않을 때 해결 방법',
        helpAria: 'macOS 최초 실행 안내',
      },
      {
        id: 'linux',
        iconCls: 'is-linux',
        svg: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" clip-rule="evenodd" aria-hidden="true"><path d="M12 1.75c-2.55 0-4.3 1.9-4.3 4.6 0 1.25.25 2.45.55 3.35-1.35 1.15-2.65 3.2-3.05 5.45-.25 1.35.3 2.55 1.3 3.15-.65.5-.95 1.15-.65 1.8.35.75 1.35 1.15 2.75 1.15 1.3 0 2.35-.45 2.85-1.05h1.1c.5.6 1.55 1.05 2.85 1.05 1.4 0 2.4-.4 2.75-1.15.3-.65 0-1.3-.65-1.8 1-.6 1.55-1.8 1.3-3.15-.4-2.25-1.7-4.3-3.05-5.45.3-.9.55-2.1.55-3.35 0-2.7-1.75-4.6-4.3-4.6Zm-1.55 3.65a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7Zm3.1 0a.85.85 0 1 1 0 1.7.85.85 0 0 1 0-1.7ZM12 7.55c1.15 0 2.1.5 2.1 1.05 0 .6-.95 1.15-2.1 1.15s-2.1-.55-2.1-1.15c0-.55.95-1.05 2.1-1.05Zm0 3.35c1.9 0 3.25 1.9 3.25 4.4 0 1.85-.9 3.1-2.25 3.35-.3.06-.65.1-1 .1s-.7-.04-1-.1c-1.35-.25-2.25-1.5-2.25-3.35 0-2.5 1.35-4.4 3.25-4.4Z"/></svg>',
        label: 'Linux 앱 받기',
        ver: this.webAppDownloads.linuxVer,
        href: linuxPrimaryHref,
        title: 'Linux 실행 파일을 내려받아요',
        helpId: 'pr-linux-run-help',
        helpTitle: 'Linux에서 앱 실행 방법',
        helpAria: 'Linux 앱 실행 안내',
      },
      {
        id: 'ios',
        iconCls: 'is-ios',
        svg: '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83ZM15.97 6.33c.68-.82 1.14-1.97 1.01-3.11-.98.04-2.16.65-2.86 1.47-.62.72-1.17 1.89-1.02 3.01 1.09.08 2.2-.55 2.87-1.37Z"/></svg>',
        label: 'iOS 홈 화면 앱',
        ver: '',
        btnId: 'pr-ios-pwa-btn',
        title: '아이폰·아이패드에서 홈 화면 앱으로 설치하는 방법을 안내해요',
      },
    ];

    const primaryDl = dlPlatforms.find((p) => p.id === primaryOsId) || dlPlatforms[0];
    const otherDls = dlPlatforms.filter((p) => p.id !== primaryDl.id);
    const morePreviewIconsHtml = otherDls
      .filter((p, idx, arr) => !(p.id === 'ios' && arr.some((x) => x.id === 'macos')))
      .map((p) => `<span class="pr-dl-mini-ic ${p.iconCls}">${p.svg}</span>`)
      .join('');

    const primaryDlHtml = `
      <span class="pr-dl-primary-group">
        ${
          primaryDl.btnId
            ? `<button type="button" id="${primaryDl.btnId}" class="pr-dl-badge ${primaryDl.iconCls} is-primary-os" title="${esc(primaryDl.title)}">
                ${primaryDl.svg}
                <span>${primaryDl.label}</span>
                ${primaryDl.ver ? `<span class="pr-dl-badge-ver">${esc(primaryDl.ver)}</span>` : ''}
              </button>`
            : `<a href="${esc(primaryDl.href || '#')}" target="_blank" rel="noopener noreferrer" class="pr-dl-badge ${primaryDl.iconCls} is-primary-os" title="${esc(primaryDl.title)}">
                ${primaryDl.svg}
                <span>${primaryDl.label}</span>
                ${primaryDl.ver ? `<span class="pr-dl-badge-ver">${esc(primaryDl.ver)}</span>` : ''}
              </a>`
        }
        ${
          primaryDl.helpId
            ? `<button type="button" class="pr-help-q-btn" id="${primaryDl.helpId}" title="${esc(primaryDl.helpTitle || '')}" aria-label="${esc(primaryDl.helpAria || '')}">?</button>`
            : ''
        }
      </span>`;

    const otherDlRowsHtml = otherDls
      .map((p) => {
        const actionHtml = p.btnId
          ? `<button type="button" id="${p.btnId}" class="pr-dl-menu-link ${p.iconCls}" title="${esc(p.title)}">
              <span class="pr-dl-mini-ic ${p.iconCls}">${p.svg}</span>
              <span class="pr-dl-menu-label">${p.label}</span>
              ${p.ver ? `<span class="pr-dl-badge-ver">${esc(p.ver)}</span>` : ''}
            </button>`
          : `<a href="${esc(p.href || '#')}" target="_blank" rel="noopener noreferrer" class="pr-dl-menu-link ${p.iconCls}" title="${esc(p.title)}">
              <span class="pr-dl-mini-ic ${p.iconCls}">${p.svg}</span>
              <span class="pr-dl-menu-label">${p.label}</span>
              ${p.ver ? `<span class="pr-dl-badge-ver">${esc(p.ver)}</span>` : ''}
            </a>`;
        const helpBtnHtml = p.helpId
          ? `<button type="button" class="pr-help-q-btn" id="${p.helpId}" title="${esc(p.helpTitle || '')}" aria-label="${esc(p.helpAria || '')}">?</button>`
          : '';
        return `<div class="pr-dl-menu-row">${actionHtml}${helpBtnHtml}</div>`;
      })
      .join('');

    const dlMoreDropdownHtml =
      !isMobileAndroidWeb && !isMobileIosWeb
        ? `
          <div class="pr-dl-more-wrap" id="pr-dl-more-wrap">
            <button
              type="button"
              class="pr-dl-more-btn"
              id="pr-dl-more-btn"
              aria-expanded="false"
              aria-haspopup="menu"
              aria-label="다른 기기 앱 다운로드"
            >
              <span class="pr-dl-more-icons" aria-hidden="true">${morePreviewIconsHtml}</span>
              <span>다른 기기</span>
              <svg class="pr-dl-more-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <div class="pr-dl-menu" role="menu" aria-label="다른 기기 앱 다운로드">
              ${otherDlRowsHtml}
            </div>
          </div>
        `
        : '';

    const webDownloadBadgesHtml = showWebDownloadBadges
      ? `
          <div class="pr-app-dl-badges${dlBadgesPlatCls}" aria-label="앱 다운로드 및 설치">
            ${primaryDlHtml}
            ${dlMoreDropdownHtml}
          </div>
        `
      : '';

    const floatingBubbleSupported = isFloatingBubbleSupported();
    const floatingBubbleOn = floatingBubbleSupported && getFloatingBubblePref();
    const homeBubbleQuickHtml = floatingBubbleSupported
      ? `
          <div class="pr-bubble-quick-wrap">
            <button
              type="button"
              class="pr-btn pr-btn-sm pr-bubble-quick-btn${floatingBubbleOn ? ' is-on' : ''}"
              id="pr-home-bubble-toggle"
              aria-pressed="${floatingBubbleOn ? 'true' : 'false'}"
            >
              <span class="pr-bubble-quick-lbl">빠른 복기 버블</span>
              <span class="pr-bubble-quick-dot" aria-hidden="true"></span>
            </button>
            <button
              type="button"
              class="pr-help-q-btn"
              id="pr-home-bubble-help"
              aria-label="빠른 복기 버블 설명"
            >?</button>
          </div>
        `
      : '';

    const iosBannerHtml = shouldShowIosPwaInlineBanner()
      ? `
        <div class="pr-ios-pwa-banner" id="pr-ios-pwa-banner">
          <div class="pr-ios-pwa-banner-text">
            <strong>아이폰에서도 앱처럼 바로 열 수 있어요</strong>
            <span>Safari 공유 메뉴에서 홈 화면에 추가해 보세요.</span>
          </div>
          <div class="pr-ios-pwa-banner-acts">
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ios-banner-open">방법 보기</button>
            <button type="button" class="pr-error-close" id="pr-ios-banner-dismiss" aria-label="안내 닫기">×</button>
          </div>
        </div>
      `
      : '';

    const heroActionsHtml = `
        <div class="pr-hero-actions">
          ${homeBubbleQuickHtml}
          <button type="button" class="pr-btn pr-btn-sm" id="pr-open-guide-btn">사용 가이드</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-try-sample-btn">샘플 체험</button>
          <button type="button" class="pr-btn" id="pr-goto-models">
            로컬 모델 · ${this.models.length}
          </button>
        </div>
    `;

    this.root.innerHTML = `
      ${iosBannerHtml}
      <section class="pr-hero${showWebDownloadBadges ? ' has-dl-badges' : ''}">
        <div class="pr-hero-head">
          <h1>로컬 AI 패보 복기</h1>
          <p>
            내 기기에 저장된 <strong>Epsilon-Prism</strong>, <strong>Miai</strong>, <strong>PxR</strong> 모델로 서버 대기 없이 패보를 복기해요.
          </p>
        </div>
        ${
          showWebDownloadBadges
            ? `
              <div class="pr-hero-bar">
                ${webDownloadBadgesHtml}
                ${heroActionsHtml}
              </div>
            `
            : heroActionsHtml
        }
      </section>

      ${
        !hasAnyPrismV4Installed(this.models) &&
        (() => {
          try {
            return localStorage.getItem('pr_prism_v4_tip_dismissed_v1') !== '1';
          } catch {
            return true;
          }
        })()
          ? (() => {
              const balEntry = PRISM_V4_CATALOG_ENTRIES[0];
              const activeV4Dl = PRISM_V4_CATALOG_ENTRIES.find((c) => c.id === this.downloadingId);
              const hasLegacyV3 = hasLegacyPrismV3Installed(this.models);
              const descTxt = hasLegacyV3
                ? '기존 Prism 3.0보다 훨씬 강한 새 버전이에요. Balance · Defense · Attack 3종으로 바로 업그레이드해 보세요.'
                : '새 버전 Epsilon-Prism 4.0 모델이 추가됐어요. Balance · Defense · Attack 스타일별 최신 모델로 복기해 보세요.';
              return `
                <div class="pr-v4-guide-strip" id="pr-home-v4-guide">
                  <div class="pr-v4-guide-text">
                    <strong>Prism 4.0이 새로 나왔어요</strong>
                    <span>${descTxt}</span>
                  </div>
                  <div class="pr-v4-guide-acts">
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-home-v4-dl-all" ${this.modelBusy ? 'disabled' : ''}>
                      ${SVG_DOWNLOAD}
                      <span>${this.batchDownloadTotal > 0 ? `받는 중 (${Math.min(this.batchDownloadIndex + 1, this.batchDownloadTotal)}/${this.batchDownloadTotal})…` : '4.0 3종 받기'}</span>
                    </button>
                    ${
                      balEntry
                        ? `<button type="button" class="pr-btn pr-btn-sm" data-dl-catalog="${esc(balEntry.id)}" ${this.modelBusy ? 'disabled' : ''}>
                            <span data-dl-btn-lbl="${esc(balEntry.id)}">${this.downloadingId === balEntry.id ? '받는 중…' : 'Balance 받기'}</span>
                          </button>`
                        : ''
                    }
                    <button type="button" class="pr-btn pr-btn-sm" id="pr-home-v4-goto-models">3종 보기</button>
                    <button type="button" class="pr-error-close" id="pr-home-v4-dismiss" aria-label="안내 닫기">×</button>
                  </div>
                  ${activeV4Dl ? `<div class="pr-v4-guide-prog">${this.renderDownloadProgressHtml(activeV4Dl)}</div>` : ''}
                </div>
              `;
            })()
          : ''
      }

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
              <div class="pr-url-input-wrap">
                <input
                  type="text"
                  id="pr-url-input"
                  class="pr-input"
                  value="${esc(this.paipuUrlInput)}"
                  placeholder="작혼·천봉·마작일번가·홀로라이브 마작 패보 URL/ID"
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="off"
                  spellcheck="false"
                  aria-autocomplete="none"
                  ${this.convertingUrl ? 'disabled' : ''}
                />
                <button
                  type="button"
                  class="pr-url-inline-btn is-clear${!this.convertingUrl && this.paipuUrlInput.length > 0 ? '' : ' is-hidden'}"
                  id="pr-url-clear-btn"
                  aria-label="입력 지우기"
                  title="입력 지우기"
                >×</button>
                <button
                  type="button"
                  class="pr-url-inline-btn is-paste${!this.convertingUrl && this.paipuUrlInput.length === 0 ? '' : ' is-hidden'}"
                  id="pr-url-paste-btn"
                  title="클립보드에서 붙여넣어 바로 불러오기"
                >붙여넣기</button>
              </div>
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
                    value="${esc(this.apiDraft ?? this.convertApiUrl)}"
                    placeholder="https://converter.example.com"
                    autocomplete="off"
                    autocorrect="off"
                    autocapitalize="off"
                    spellcheck="false"
                    aria-autocomplete="none"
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
                  placeholder="MJAI JSONL, 천봉 JSON 또는 tenhou.net/6/#json=... 붙여넣기"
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
                    (c) => !c.legacy && (!targetMode || c.mode === targetMode),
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
                                    ? `전부 받는 중 · ${Math.min(this.batchDownloadIndex + 1, this.batchDownloadTotal)}/${this.batchDownloadTotal}…`
                                    : `전부 받기 · ${missingSuggested.length}`
                                }</span>
                              </button>`
                            : ''
                        }
                      </div>
                      <p class="pr-quick-dl-hint">4인마작은 Prism 4.0이나 Miai부터 받아두면 바로 복기할 수 있어요.</p>
                      <div class="pr-quick-dl-row">
                        ${suggested
                          .map((c) => {
                            const btnName =
                              c.engine === 'prism' ? formatPrismLabel(c.version, 'short', c.mode) : c.name;
                            return `
                          <button type="button" class="pr-btn pr-btn-sm" data-dl-catalog="${esc(c.id)}" ${this.modelBusy ? 'disabled' : ''}>
                            ${SVG_DOWNLOAD}
                            <span data-dl-btn-lbl="${esc(c.id)}">${this.downloadingId === c.id ? `받는 중 ${dlPct}%` : `${esc(btnName)} · ${esc(c.sizeLabel)}`}</span>
                          </button>
                        `;
                          })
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
              1. 작혼·천봉·마작일번가·홀로라이브 마작 패보 링크를 넣거나 패보 파일을 불러와요.<br />
              2. <strong>로컬 모델</strong> 탭에서 Prism 4.0이나 Miai, PxR 모델을 내려받아 주세요.<br />
              3. 복기를 시작하면 퀴즈와 국면 편집까지 내 기기 안에서 바로 이어서 쓸 수 있어요.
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
              if (low === 'miai-c' || low === 'miai-3p-c') return 102;
              if (low === 'miai-a' || low === 'miai-3p-a') return 104;
              if (low === 'miai-h') return 106;
              if (low.startsWith('miai')) return 108;
              if (low.startsWith('pxr')) return 120;
              if (low.includes('prism')) return 130 + prismVersionSortRank(low, m);
              return 200;
            };
            return { priMv, sorted: [...list].sort((a, b) => priRank(a.modelVersion) - priRank(b.modelVersion)) };
          };
          const abbrOf = (t: (typeof targets)[number]) => {
            const low = t.modelVersion.toLowerCase();
            let lbl = t.title.slice(0, 3);
            let cls = 'is-prism';
            if (low.includes('prism') || t.model.engine === 'prism') {
              lbl = formatPrismLabel(low, 'compact', t.model.mode);
              cls = 'is-prism';
            }
            else if (low.includes('miai') && low.endsWith('-a')) { lbl = 'MA'; cls = 'is-miai-a'; }
            else if (low.includes('miai') && low.endsWith('-b')) { lbl = 'MB'; cls = 'is-miai-b'; }
            else if (low.includes('miai') && low.endsWith('-c')) { lbl = 'MC'; cls = 'is-miai-c'; }
            else if (low.includes('miai') && low.endsWith('-h')) { lbl = 'MH'; cls = 'is-miai-h'; }
            else if (low.startsWith('pxr')) { lbl = 'Px'; cls = 'is-pxr'; }
            else if (low.startsWith('custom-')) {
              const slot =
                typeof (window as unknown as { __paipuCustomColorSlot?: (v: string) => number }).__paipuCustomColorSlot === 'function'
                  ? (window as unknown as { __paipuCustomColorSlot: (v: string) => number }).__paipuCustomColorSlot(low)
                  : 0;
              lbl = t.title.slice(0, 3);
              cls = `is-custom is-custom-${slot}`;
            }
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
    document.getElementById('pr-home-bubble-toggle')?.addEventListener('click', (ev) => {
      ev.preventDefault();
      this.handleFloatingBubbleToggle(!getFloatingBubblePref());
    });
    this.bindBubbleHelpHoldButton(document.getElementById('pr-home-bubble-help'));
    document.getElementById('pr-open-guide-btn')?.addEventListener('click', () => this.openFirstVisitGuide());
    document.getElementById('pr-try-sample-btn')?.addEventListener('click', () => this.openDemoSampleReview());
    const dlMoreWrap = document.getElementById('pr-dl-more-wrap');
    const dlMoreBtn = document.getElementById('pr-dl-more-btn');
    if (dlMoreWrap && dlMoreBtn) {
      let onOutsideClick: ((ev: MouseEvent) => void) | null = null;
      let onKeyDown: ((ev: KeyboardEvent) => void) | null = null;
      const closeDlMenu = () => {
        dlMoreWrap.classList.remove('is-open');
        dlMoreBtn.setAttribute('aria-expanded', 'false');
        if (onOutsideClick) {
          document.removeEventListener('click', onOutsideClick);
          onOutsideClick = null;
        }
        if (onKeyDown) {
          document.removeEventListener('keydown', onKeyDown);
          onKeyDown = null;
        }
      };
      dlMoreBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (dlMoreWrap.classList.contains('is-open')) {
          closeDlMenu();
          return;
        }
        dlMoreWrap.classList.add('is-open');
        dlMoreBtn.setAttribute('aria-expanded', 'true');
        onOutsideClick = (e: MouseEvent) => {
          if (!dlMoreWrap.isConnected || !dlMoreWrap.contains(e.target as Node)) closeDlMenu();
        };
        onKeyDown = (e: KeyboardEvent) => {
          if (!dlMoreWrap.isConnected || e.key === 'Escape') closeDlMenu();
        };
        document.addEventListener('click', onOutsideClick);
        document.addEventListener('keydown', onKeyDown);
      });
      dlMoreWrap.querySelectorAll('.pr-dl-menu-link, .pr-help-q-btn').forEach((el) => {
        el.addEventListener('click', () => closeDlMenu());
      });
    }
    document.getElementById('pr-ios-pwa-btn')?.addEventListener('click', () => openIosPwaGuideModal());
    document.getElementById('pr-ios-banner-open')?.addEventListener('click', () => openIosPwaGuideModal());
    document.getElementById('pr-ios-banner-dismiss')?.addEventListener('click', () => {
      dismissIosPwaInlineBanner();
      document.getElementById('pr-ios-pwa-banner')?.remove();
    });
    document.getElementById('pr-win-smartscreen-help')?.addEventListener('click', () => {
      void this.confirmDelete(
        'Windows 다운로드 경고가 뜰 때',
        '새 버전 설치 파일이 올라온 직후에는 Edge나 Windows에서 확인되지 않은 프로그램 경고가 뜰 수 있어요.\n\n1. Edge에서 다운로드가 막히면 다운로드 항목의 점 세 개 버튼을 누르고 유지 → 자세히 표시 → 그래도 계속을 선택해 주세요.\n2. Windows의 PC 보호 창이 뜨면 추가 정보 → 실행을 눌러 설치를 이어갈 수 있어요.\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.',
        '알겠어요',
      );
    });
    document.getElementById('pr-macos-gatekeeper-help')?.addEventListener('click', () => {
      void this.confirmDelete(
        'macOS에서 앱이 열리지 않을 때',
        'Apple 공증이 없는 오픈소스 무료 앱이라 처음 열 때 확인되지 않은 개발자 또는 손상된 앱 경고가 뜰 수 있어요.\n\n1. 내려받은 설치 파일을 열어 앱을 응용 프로그램 폴더로 옮겨 주세요.\n2. 처음 열 때 경고가 뜨면 시스템 설정 → 개인정보 보호 및 보안 아래쪽에서 확인 없이 열기를 눌러 주세요.\n3. 그래도 열리지 않으면 터미널 앱을 열고 아래 명령을 한 번 실행해 주세요.\nxattr -cr /Applications/paipu-review.app\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.',
        '알겠어요',
      );
    });
    document.getElementById('pr-linux-run-help')?.addEventListener('click', () => {
      void this.confirmDelete(
        'Linux에서 앱 실행하기',
        'AppImage 파일은 별도 설치 없이 바로 실행할 수 있어요.\n\n1. 파일 속성에서 실행 허용을 켜거나 터미널에서 chmod +x 명령으로 실행 권한을 주세요.\n2. Ubuntu나 Debian 계열에서는 GitHub 릴리스 페이지의 deb 설치 파일도 이용할 수 있어요.\n\n모든 소스코드와 빌드 과정은 GitHub에 투명하게 공개되어 있어요.',
        '알겠어요',
      );
    });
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
      const filename = `${baseName}.json`;
      void saveTextDownloadFile(filename, content, 'application/json;charset=utf-8').then((res) => {
        if (res.ok) {
          this.showToast(
            res.via === 'web'
              ? `패보 JSON 저장 시작: ${filename}`
              : `패보 JSON 저장 완료: ${res.location || filename}`,
          );
        } else {
          this.showToast(`패보 JSON 저장 실패: ${res.error || '알 수 없는 오류'}`);
        }
      });
    });

    document.getElementById('pr-toggle-api-panel')?.addEventListener('click', () => {
      this.convertApiPanelOpen = !this.convertApiPanelOpen;
      this.render();
    });

    const tryAutoLoadPastedPaipu = (rawText: string) => {
      const val = rawText.trim();
      if (!val || this.convertingUrl) return;
      if (extractTenhouInlineJson(val) || isTenhouInlineJsonUrl(val)) {
        this.paipuUrlInput = val;
        void this.handleConvertPaipuUrl();
        return;
      }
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
    const urlClearBtn = document.getElementById('pr-url-clear-btn') as HTMLButtonElement | null;
    const urlPasteBtn = document.getElementById('pr-url-paste-btn') as HTMLButtonElement | null;
    const syncUrlInlineBtns = () => {
      const hasVal = !this.convertingUrl && Boolean(urlInput?.value.length);
      urlClearBtn?.classList.toggle('is-hidden', !hasVal);
      urlPasteBtn?.classList.toggle('is-hidden', this.convertingUrl || hasVal);
    };
    urlInput?.addEventListener('input', (ev) => {
      const prevLen = this.paipuUrlInput.length;
      this.paipuUrlInput = urlInput.value;
      syncUrlInlineBtns();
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
        syncUrlInlineBtns();
        tryAutoLoadPastedPaipu(val);
      }, 0);
    });
    urlInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handleConvertPaipuUrl();
      }
    });
    urlClearBtn?.addEventListener('click', () => {
      this.paipuUrlInput = '';
      if (urlInput) {
        urlInput.value = '';
        urlInput.focus();
      }
      syncUrlInlineBtns();
    });
    urlPasteBtn?.addEventListener('click', async () => {
      if (this.convertingUrl) return;
      const text = (await this.readClipboardTextSafe(true)).trim();
      if (!text) {
        this.showToast('클립보드가 비어 있거나 접근 권한이 없습니다. 입력란을 길게 눌러 붙여넣어 주세요.');
        urlInput?.focus();
        return;
      }
      this.paipuUrlInput = text;
      if (urlInput) urlInput.value = text;
      syncUrlInlineBtns();
      if (extractTenhouInlineJson(text) || isTenhouInlineJsonUrl(text)) {
        void this.handleConvertPaipuUrl();
        return;
      }
      if (isLikelyPaipuUrlOrId(text)) {
        if (this.convertApiUrl) {
          void this.handleConvertPaipuUrl();
        }
        return;
      }
      if (
        (text.startsWith('{') && (text.includes('"log"') || text.includes('"type"'))) ||
        (text.startsWith('[') && text.includes('"type"'))
      ) {
        void this.handlePaipuText(text, 'pasted_paipu.jsonl');
        return;
      }
      urlInput?.focus();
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
        const previous = getSyncApiBase();
        const saved = setSavedConvertApiUrl(apiBaseInput?.value || '');
        this.convertApiUrl = getSavedConvertApiUrl();
        this.apiDraft = null;
        if (previous !== this.convertApiUrl) {
          resetCloudSession();
          this.authProviders = { discord: false, github: false };
          void this.initCloudAccount(false);
        }
        this.convertApiCheckOk = true;
        this.convertApiCheckMsg = saved ? '변환 API 주소를 저장했습니다.' : '변환 API 주소를 초기화했습니다.';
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
        this.apiDraft = normalizeApiBase(raw);
      } catch (err) {
        this.convertApiCheckOk = false;
        this.convertApiCheckMsg = err instanceof Error ? err.message : String(err);
        this.render();
        return;
      }
      this.convertApiCheckOk = null;
      this.convertApiCheckMsg = '연결 확인 중…';
      this.render();
      const draft = this.apiDraft;
      const health = await checkConvertApiHealth(draft);
      if (draft !== this.apiDraft) return;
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
      try {
        this.userNicknames = addUserNickname(nick, plat);
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : '닉네임을 저장하지 못했습니다.');
        return;
      }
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
      try {
        this.userNicknames = addUserNickname(val, plat);
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : '닉네임을 저장하지 못했습니다.');
        return;
      }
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
      if (isNativeApp() || typeof Notification === 'undefined') return;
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
      const suggested = OFFICIAL_MODEL_CATALOG.filter(
        (c) => !c.legacy && (!targetMode || c.mode === targetMode),
      );
      void this.handleCatalogDownloadAll(suggested);
    });

    document.getElementById('pr-home-v4-dl-all')?.addEventListener('click', () => {
      void this.handleCatalogDownloadAll(PRISM_V4_CATALOG_ENTRIES);
    });

    document.getElementById('pr-home-v4-goto-models')?.addEventListener('click', () => {
      this.switchView('models');
    });

    document.getElementById('pr-home-v4-dismiss')?.addEventListener('click', () => {
      try {
        localStorage.setItem('pr_prism_v4_tip_dismissed_v1', '1');
      } catch {
        // ignore
      }
      document.getElementById('pr-home-v4-guide')?.remove();
    });
  }

  private async handleConvertPaipuUrl(): Promise<void> {
    if (this.convertingUrl) return;
    this.paipuError = '';
    const isInlineTenhou = isTenhouInlineJsonUrl(this.paipuUrlInput);
    if (!this.convertApiUrl && !isInlineTenhou) {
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
      const rawUrl = this.paipuUrlInput.trim();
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
      if (rawUrl && rawUrl.length <= 2048) {
        this.lastLoadedPaipuUrl = rawUrl;
        this.clipDismissedText = rawUrl;
      }
      this.paipuUrlInput = '';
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
    if (text.length > MAX_PAIPU_UPLOAD_BYTES || new TextEncoder().encode(text).byteLength > MAX_PAIPU_UPLOAD_BYTES) {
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

    // If user pasted a Majsoul/Tenhou URL or bare paipu ID into the text box, route directly to URL converter.
    // Inline Tenhou JSON URLs (`tenhou.net/6/#json=...`, `/5/#json=...`) stay local and parse directly below.
    const isInlineTenhou = Boolean(extractTenhouInlineJson(trimmed)) || isTenhouInlineJsonUrl(trimmed);
    if (!isInlineTenhou && !trimmed.startsWith('{') && !trimmed.includes('\n') && isLikelyPaipuUrlOrId(trimmed)) {
      this.paipuUrlInput = trimmed;
      await this.handleConvertPaipuUrl();
      return;
    }

    // Check if user dropped an already-completed `.review.json` (ReviewResultV1)
    if (trimmed.startsWith('{') && !trimmed.includes('\n{')) {
      try {
        let parsed: unknown;
        try {
          parsed = safeJsonParse<unknown>(trimmed);
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
          // JSON Lines may contain more than one top-level value.
        }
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
        this.paipuError = err instanceof Error ? err.message : '복기 파일 처리에 실패했습니다.';
        this.render();
        return;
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
    if (!isNativeApp() && typeof Notification !== 'undefined' && Notification.permission === 'default') {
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

    // Release any idle Live Play WebGPU/WASM workers & weight caches before full-game review
    // so GPU VRAM & RAM never contend (preventing silent WebGPU->WASM slowdowns on repeat reviews).
    this.livePlay?.releaseAiPoolForReview();

    let finishedCleanly = false;
    try {
      const completedReviews: ReviewResultV1[] = [];
      const bytesCache = new Map<string, Uint8Array>();
      let lastUiEmitAt = 0;

      const emitProgress = (targetTitle: string, p: ReviewProgress) => {
        this.progress = p;
        const nowTs = performance.now();
        const isTerminalOrStage = p.stage !== 'analyzing' || p.completed >= p.total;
        if (!isTerminalOrStage && nowTs - lastUiEmitAt < 120) {
          return;
        }
        lastUiEmitAt = nowTs;
        const pctNow = this.computeReviewPct();
        updateNativeBackgroundTask(
          `${targetTitle} 복기 중`,
          p.detail || '',
          p.completed,
          p.total,
        );
        this.syncFloatingBubbleStatus({
          state: 'reviewing',
          progress: pctNow,
          detail: `${targetTitle} · ${p.detail || ''}`,
        });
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
            ? await (await import('../engines/miaiRunner.ts')).runMiaiReview({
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
              ? await (await import('../engines/pxrRunner.ts')).runPxrReview({
                  paipu: activePaipu,
                  modelId: target.model.id,
                  ptBytes: weightsBytes,
                  modelVersion: target.modelVersion,
                  seatsToAnalyze,
                  onProgress: (p) => emitProgress(target.title, p),
                })
              : target.model.engine === 'custom'
                ? await (await import('../engines/customOnnxRunner.ts')).runCustomOnnxReview({
                    paipu: activePaipu,
                    modelId: target.model.id,
                    onnxBytes: weightsBytes,
                    modelVersion: target.modelVersion,
                    modelMode: target.model.mode,
                    temperature: target.model.temperature,
                    seatsToAnalyze,
                    onProgress: (p) => emitProgress(target.title, p),
                  })
                : await (await import('../engines/prismRunner.ts')).runPrismReview({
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
        const stillNeeded = targets.slice(i + 1).some((t) => t.model.id === target.model.id);
        if (!stillNeeded) bytesCache.delete(target.model.id);
        this.updateBgReviewBanner();
        if (this.view === 'review') this.render();
      }

      const elapsed = ((performance.now() - this.runStartedAt) / 1000).toFixed(1);
      await this.refreshData();
      this.running = false;
      this.progress = null;
      this.batchTargets = [];
      this.batchDoneKeys = new Set();
      if (this.paipuUrlInput.trim()) {
        this.lastLoadedPaipuUrl = this.paipuUrlInput.trim();
        this.clipDismissedText = this.paipuUrlInput.trim();
      }
      this.paipuUrlInput = '';
      finishedCleanly = true;

      const doneMsg =
        completedReviews.length > 1
          ? `${completedReviews.length}개 모델 비교 복기 완료 · ${elapsed}초`
          : `복기 완료 · ${elapsed}초`;
      notifyNativeReviewComplete('AI 복기 완료', doneMsg);
      this.syncFloatingBubbleStatus({
        state: this.bgReviewQueue.length > 0 ? 'converting' : 'done',
        progress: 100,
        detail: doneMsg,
        doneLabel: doneMsg,
      });

      const prefModel = getPrimaryReviewModel(completedReviews[0].mode).toLowerCase();
      const primaryResult =
        (prefModel
          ? completedReviews.find((r) => r.model_version.toLowerCase() === prefModel)
          : undefined) || completedReviews[0];

      // Fire Web Notification & gentle vibration on mobile/desktop browsers when backgrounded or on another tab
      if (!isNativeApp() && (document.hidden || this.view !== 'review')) {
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

      const rawJump =
        this.pendingRawReviewJump && this.pendingRawReviewJump.paipuId === primaryResult.paipu_id
          ? this.pendingRawReviewJump
          : null;
      const isViewingSameRawPaipu = Boolean(
        this.view === 'viewer' &&
          this.activeViewerArgs?.review &&
          this.activeViewerArgs.review.paipu_id === primaryResult.paipu_id &&
          isRawPaipuReview(this.activeViewerArgs.review),
      );
      if (rawJump) this.pendingRawReviewJump = null;

      if (this.view === 'review' || isViewingSameRawPaipu) {
        this.showToast(doneMsg);
        this.updateBgReviewBanner();
        await this.openReviewInViewer(
          primaryResult,
          activeFocusSeat,
          rawJump ? { roundIdx: rawJump.roundIdx, stepIdx: rawJump.stepIdx } : undefined,
        );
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
      if (this.bgReviewQueue.length > 0 && !this.bgQueueProcessing) {
        void this.processBgReviewQueue();
      } else if (!finishedCleanly) {
        this.syncFloatingBubbleStatus({ state: 'idle', progress: 0, detail: '' });
      }
    }
  }

  // =========================================================================
  // View 2: Local Model Vault (OPFS / IndexedDB)
  // =========================================================================

  private renderModelManager(targetRoot?: HTMLElement): void {
    const mountEl = targetRoot ?? this.root;
    if (!cachedModelsView) {
      mountEl.innerHTML = `<section class="pr-card"><div class="pr-empty">${esc(translateText('초기화 중…', this.lang))}</div></section>`;
      void import('./modelsView.ts').then((mod) => {
        cachedModelsView = mod;
        if (this.view === 'models' || this.view === 'account') this.render();
      });
      return;
    }
    cachedModelsView.renderModelManagerView({
      root: mountEl,
      models: this.models,
      storageInfo: this.storageInfo,
      modelBusy: this.modelBusy,
      modelError: this.modelError,
      downloadingId: this.downloadingId,
      batchDownloadTotal: this.batchDownloadTotal,
      batchDownloadIndex: this.batchDownloadIndex,
      renderDownloadProgressHtml: (entry) => this.renderDownloadProgressHtml(entry),
      onBackToReview: () => this.switchView('review'),
      onClearModelError: () => {
        this.modelError = '';
        this.render();
      },
      onImportFiles: (importer) => void this.handleModelImport(importer),
      onDownloadCatalog: (entry) => void this.handleCatalogDownload(entry),
      onDownloadAllCatalog: (entries) => void this.handleCatalogDownloadAll(entries),
      onDeleteModel: (id) => {
        void (async () => {
          const m = this.models.find((x) => x.id === id);
          const ok = await this.confirmDelete(
            '로컬 모델 삭제',
            `${m ? m.label : '선택한'} 모델을 기기 저장소에서 삭제하시겠습니까?
필요할 때 다시 내려받을 수 있습니다.`,
            '삭제',
          );
          if (!ok) return;
          await deleteStoredModel(id);
          await this.refreshData();
          this.showToast('로컬 모델을 저장소에서 삭제했습니다.');
          this.render();
        })();
      },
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
      if (this.view === 'models' || this.view === 'account' || this.view === 'review') this.render();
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
    if (!cachedAnalyticsView) {
      this.root.innerHTML = `<section class="pr-card"><div class="pr-empty">${esc(translateText('초기화 중…', this.lang))}</div></section>`;
      void import('./analyticsView.ts').then((mod) => {
        cachedAnalyticsView = mod;
        if (this.view === 'library') this.render();
      });
      return;
    }
    const dash = computeLibraryDashboard(this.enrichedRows, this.libFilter, this.userNicknames);
    const modelsPerPaipu = new Map<string, number>();
    const reviewedModelsByPaipu = new Map<string, Set<string>>();
    const repItemByPaipu = new Map<string, ReviewLibraryItem>();
    for (const item of this.library) {
      modelsPerPaipu.set(item.paipu_id, (modelsPerPaipu.get(item.paipu_id) ?? 0) + 1);
      if (!reviewedModelsByPaipu.has(item.paipu_id)) {
        reviewedModelsByPaipu.set(item.paipu_id, new Set());
      }
      reviewedModelsByPaipu.get(item.paipu_id)!.add(item.model_version.toLowerCase());
      if (!repItemByPaipu.has(item.paipu_id)) {
        repItemByPaipu.set(item.paipu_id, item);
      }
    }

    const filteredPaipuIds = new Set(dash.filteredRows.map((r) => r.paipuId));
    const allTargets: ModelRunTarget[] = [
      ...this.availableRunTargets('4p'),
      ...this.availableRunTargets('3p'),
    ];
    const batchOptions = allTargets
      .map((t) => {
        const mvLow = t.modelVersion.toLowerCase();
        let missing = 0;
        for (const [pid, item] of repItemByPaipu.entries()) {
          if (item.mode !== t.model.mode) continue;
          if (!reviewedModelsByPaipu.get(pid)?.has(mvLow)) missing++;
        }
        return {
          key: t.key,
          label: t.title,
          mode: t.model.mode,
          missingCount: missing,
        };
      })
      .filter((o) => o.missingCount > 0);

    if (
      batchOptions.length > 0 &&
      !batchOptions.some((o) => o.key === this.libBatchSelectedKey)
    ) {
      this.libBatchSelectedKey = batchOptions[0].key;
    }
    const selBatchTarget = allTargets.find((t) => t.key === this.libBatchSelectedKey);
    let filteredMissingCount = 0;
    if (selBatchTarget) {
      const mvLow = selBatchTarget.modelVersion.toLowerCase();
      for (const pid of filteredPaipuIds) {
        const item = repItemByPaipu.get(pid);
        if (!item || item.mode !== selBatchTarget.model.mode) continue;
        if (!reviewedModelsByPaipu.get(pid)?.has(mvLow)) filteredMissingCount++;
      }
    }

    this.root.innerHTML = cachedAnalyticsView.renderLibraryViewHtml({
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
      batchState: {
        open: this.libBatchOpen,
        running: this.libBatchRunning,
        options: batchOptions,
        selectedKey: this.libBatchSelectedKey,
        scope: this.libBatchScope,
        filteredMissingCount,
        done: this.libBatchDone,
        total: this.libBatchTotal,
        detail: this.libBatchDetail,
      },
    });

    document.getElementById('pr-lib-toggle-batch')?.addEventListener('click', () => {
      this.libBatchOpen = !this.libBatchOpen;
      this.render();
    });
    const batchSel = document.getElementById('pr-lib-batch-model') as HTMLSelectElement | null;
    batchSel?.addEventListener('change', () => {
      this.libBatchSelectedKey = batchSel.value;
      this.render();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-lib-batch-scope]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = btn.dataset.libBatchScope;
        if (sc === 'filtered' || sc === 'all') {
          this.libBatchScope = sc;
          this.render();
        }
      });
    });
    document.getElementById('pr-lib-batch-start')?.addEventListener('click', () => {
      if (!selBatchTarget) return;
      const mvLow = selBatchTarget.modelVersion.toLowerCase();
      const pool = this.libBatchScope === 'filtered' ? Array.from(filteredPaipuIds) : Array.from(repItemByPaipu.keys());
      const queueItems = pool
        .map((pid) => repItemByPaipu.get(pid))
        .filter(
          (item): item is ReviewLibraryItem =>
            item !== undefined &&
            item.mode === selBatchTarget.model.mode &&
            !reviewedModelsByPaipu.get(item.paipu_id)?.has(mvLow),
        );
      void this.runLibraryBatchReview(selBatchTarget, queueItems);
    });
    document.getElementById('pr-lib-batch-stop')?.addEventListener('click', () => {
      this.libBatchCancel = true;
      this.showToast('현재 대국 완료 후 일괄 복기를 중단합니다.');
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
      this.libFilter.onlyMine = !this.libFilter.onlyMine;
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
        this.libPlayStyleModeUserPicked = true;
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-drill-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mv = btn.dataset.drillModel || 'all';
        const md = (btn.dataset.drillMode as '4p' | '3p') || 'all';
        const cat = (btn.dataset.drillCat as QuizCategoryFilter) || 'all';
        this.quizActivePreset = 'custom';
        this.quizSource =
          (this.libFilter.onlyMine || this.statsOnlyMine) && this.userNicknames.length > 0
            ? 'mine'
            : 'all';
        this.blunderModeFilter = md;
        this.quizModelFilter = mv;
        this.quizPaipuFilter = 'all';
        this.quizSevFilter = 'bad';
        this.quizCatFilter = cat;
        this.quizSitFilter = 'all';
        this.quizTurnFilter = 'all';
        this.quizSort = 'random';
        this.quizSessionAnswered = 0;
        this.quizSessionCorrect = 0;
        this.quizStats = resetQuizStreak();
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
        const ids = parseReviewIds(raw, this.library);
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
        const ids = parseReviewIds(raw, this.library);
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

  private reconstructParsedPaipuFromReview(rev: ReviewResultV1): ParsedPaipu | null {
    if (!rev.rounds || rev.rounds.length === 0) return null;
    const events: MjaiEvent[] = [
      {
        type: 'start_game',
        names: rev.seats.map((s) => s.nickname || `Player ${s.seat_id + 1}`),
      },
    ];
    const rounds: ParsedPaipu['rounds'] = [];
    for (const r of rev.rounds) {
      if (!Array.isArray(r.events) || r.events.length === 0) continue;
      events.push(...r.events);
      const { decisions: _d, ...rest } = r;
      rounds.push(rest);
    }
    if (rounds.length === 0) return null;
    events.push({ type: 'end_game' });
    return {
      paipu_id: rev.paipu_id,
      source_name: rev.source_name || `${rev.paipu_id}.jsonl`,
      paipu_url: rev.paipu_url,
      mode: rev.mode,
      round_type: rev.round_type,
      seats: rev.seats,
      events,
      rounds,
      game_time_ms: rev.game_time_ms,
    };
  }

  private async runLibraryBatchReview(
    target: ModelRunTarget,
    queueItems: ReviewLibraryItem[],
  ): Promise<void> {
    if (this.libBatchRunning || this.running) {
      this.showToast('이미 다른 복기가 진행 중입니다.');
      return;
    }
    if (!queueItems.length) {
      this.showToast('추가 복기할 미복기 대국이 없습니다.');
      return;
    }

    this.libBatchRunning = true;
    this.libBatchCancel = false;
    this.libBatchOpen = true;
    this.libBatchDone = 0;
    this.libBatchTotal = queueItems.length;
    this.libBatchDetail = `${target.title} 모델 로드 중…`;
    this.render();

    let okCount = 0;
    let failCount = 0;
    this.livePlay?.releaseAiPoolForReview();
    try {
      const weightsBytes = await loadModelBytes(target.model.id);
      const updateBatchDom = (detail: string) => {
        this.libBatchDetail = detail;
        if (this.view === 'library') {
          const pct = this.libBatchTotal > 0 ? Math.min(100, Math.round((this.libBatchDone / this.libBatchTotal) * 100)) : 0;
          const fill = document.getElementById('pr-lib-batch-fill');
          const det = document.getElementById('pr-lib-batch-detail');
          const meta = document.getElementById('pr-lib-batch-meta');
          if (fill && det && meta) {
            fill.style.width = `${pct}%`;
            det.textContent = translateText(detail, this.lang);
            meta.textContent = `${this.libBatchDone}/${this.libBatchTotal} (${pct}%)`;
          } else {
            this.render();
          }
        }
      };

      for (let i = 0; i < queueItems.length; i++) {
        if (this.libBatchCancel) break;
        const item = queueItems[i];
        updateBatchDom(`${i + 1}/${queueItems.length}대국 · ${target.title} 준비 중…`);
        try {
          const stored = await loadLibraryReview(item.id);
          const paipu = stored ? this.reconstructParsedPaipuFromReview(stored.payload) : null;
          if (!stored || !paipu) {
            failCount++;
            this.libBatchDone++;
            continue;
          }
          const focusSeat = stored.focus_seat ?? item.focus_seat ?? 0;
          const result =
            target.model.engine === 'miai'
              ? await (await import('../engines/miaiRunner.ts')).runMiaiReview({
                  paipu,
                  modelId: target.model.id,
                  modelBytes: weightsBytes,
                  bot: target.bot ?? 'B',
                  modelVersion: target.modelVersion,
                  backend: 'auto',
                  onProgress: (p) => updateBatchDom(`${i + 1}/${queueItems.length}대국 · ${p.detail || target.title}`),
                })
              : target.model.engine === 'pxr'
                ? await (await import('../engines/pxrRunner.ts')).runPxrReview({
                    paipu,
                    modelId: target.model.id,
                    ptBytes: weightsBytes,
                    modelVersion: target.modelVersion,
                    onProgress: (p) => updateBatchDom(`${i + 1}/${queueItems.length}대국 · ${p.detail || target.title}`),
                  })
                : target.model.engine === 'custom'
                  ? await (await import('../engines/customOnnxRunner.ts')).runCustomOnnxReview({
                      paipu,
                      modelId: target.model.id,
                      onnxBytes: weightsBytes,
                      modelVersion: target.modelVersion,
                      modelMode: target.model.mode,
                      temperature: target.model.temperature,
                      onProgress: (p) => updateBatchDom(`${i + 1}/${queueItems.length}대국 · ${p.detail || target.title}`),
                    })
                  : await (await import('../engines/prismRunner.ts')).runPrismReview({
                    paipu,
                    modelId: target.model.id,
                    modelJson: target.model.modelJson ?? {},
                    weightsBytes,
                    modelVersion: target.modelVersion,
                    onProgress: (p) => updateBatchDom(`${i + 1}/${queueItems.length}대국 · ${p.detail || target.title}`),
                  });

          await saveReviewToLibrary(result, { focusSeat });
          okCount++;
        } catch (err) {
          failCount++;
          console.warn('[batchReview] failed on item', item.id, err);
        }
        this.libBatchDone = i + 1;
        await this.refreshData();
        if (this.view === 'library') this.render();
      }
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '일괄 복기 중 오류가 발생했습니다.');
    } finally {
      this.libBatchRunning = false;
      this.libBatchDetail = '';
      await this.refreshData();
      if (this.libBatchCancel) {
        this.showToast(`일괄 복기 중단됨 · ${okCount}대국 완료`);
      } else if (failCount > 0) {
        this.showToast(`일괄 복기 완료 · ${okCount}대국 성공, ${failCount}대국 실패`);
      } else if (okCount > 0) {
        this.showToast(`${target.title} · ${okCount}대국 일괄 복기 완료`);
      }
      this.libBatchCancel = false;
      this.render();
    }
  }

  private renderAnalytics(): void {
    if (!cachedAnalyticsView) {
      this.root.innerHTML = `<section class="pr-card"><div class="pr-empty">${esc(translateText('초기화 중…', this.lang))}</div></section>`;
      void import('./analyticsView.ts').then((mod) => {
        cachedAnalyticsView = mod;
        if (this.view === 'analytics') this.render();
      });
      return;
    }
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
    const seenAnGames = new Set<string>();
    for (const r of this.enrichedRows) {
      if (r.excluded || r.mode !== this.anMode) continue;
      if (this.anOnlyMine && this.userNicknames.length > 0 && !matchesUserNickname(r.seatName, this.userNicknames, r.platform, this.userNicknameEntries)) {
        continue;
      }
      const gKey = `${r.paipuId}::${r.seat}`;
      if (seenAnGames.has(gKey)) continue;
      seenAnGames.add(gKey);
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

    this.root.innerHTML = cachedAnalyticsView.renderAnalyticsViewHtml({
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
      defaultStatsMode: getDefaultStatsModePref(),
    });

    document.getElementById('pr-an-toggle-filters')?.addEventListener('click', () => {
      this.anFiltersOpen = !this.anFiltersOpen;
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
        this.quizSessionAnswered = 0;
        this.quizSessionCorrect = 0;
        this.quizStats = resetQuizStreak();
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
        this.anModeUserPicked = true;
        this.anModelVersion = '';
        this.anCompareActive = false;
        this.anCompareA = '';
        this.anCompareB = '';
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-an-default-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pref = btn.dataset.anDefaultMode as DefaultStatsModePref | undefined;
        if (!pref) return;
        setDefaultStatsModePref(pref);
        const resolved = resolveDefaultStatsMode(pref, this.enrichedRows);
        this.anMode = resolved;
        this.anModeUserPicked = false;
        this.anModelVersion = '';
        this.anCompareActive = false;
        this.anCompareA = '';
        this.anCompareB = '';
        this.libPlayStyleMode = resolved;
        this.libPlayStyleModeUserPicked = false;
        this.showToast('내 데이터 기본 종목 설정을 저장했어요.');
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
      this.anOnlyMine = !this.anOnlyMine;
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

    document.querySelectorAll<HTMLButtonElement>('[data-miai-metric-help]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const kind = btn.dataset.miaiMetricHelp || '';
        const existing = document.getElementById('pr-miai-metric-pop');
        if (existing && existing.dataset.kind === kind && existing.classList.contains('is-open')) {
          existing.classList.remove('is-open');
          btn.classList.remove('is-open');
          return;
        }
        document.querySelectorAll('.pr-help-q-btn.is-open').forEach((b) => b.classList.remove('is-open'));
        let pop = existing;
        if (!pop) {
          pop = document.createElement('div');
          pop.id = 'pr-miai-metric-pop';
          pop.className = 'pr-bubble-help-toast pr-miai-metric-pop';
          pop.setAttribute('role', 'dialog');
          pop.innerHTML = `
            <div class="pr-bubble-help-toast-body">
              <strong class="pr-bubble-help-toast-title"></strong>
              <p class="pr-bubble-help-toast-desc"></p>
            </div>
          `;
          document.body.appendChild(pop);
          document.addEventListener('click', (docEv) => {
            const p = document.getElementById('pr-miai-metric-pop');
            if (!p || !p.classList.contains('is-open')) return;
            const tgt = docEv.target as HTMLElement | null;
            if (tgt && (p.contains(tgt) || tgt.closest('[data-miai-metric-help]'))) return;
            p.classList.remove('is-open');
            document.querySelectorAll('[data-miai-metric-help].is-open').forEach((b) => b.classList.remove('is-open'));
          });
        }
        const title = kind === 'blunder' ? '악수율' : '어그리먼트';
        const desc =
          kind === 'blunder'
            ? 'Miai가 내가 둔 수를 1% 미만의 확률로만 선택할 장면의 비율입니다.'
            : '각 장면에서 내가 둔 수를 Miai가 자신의 최선 수와 비교해 얼마나 선택할 만하다고 보는지 평균낸 지표입니다. Miai의 1순위 추천과 완전히 똑같이 둔 비율인 일치율과는 다르며, 최선 수에 가까운 차선책을 골랐을 때도 그만큼 점수가 반영됩니다. Miai 분석에 따르면 어그리먼트는 플레이어의 실력과 일정한 상관관계를 보입니다.';
        const titleEl = pop.querySelector<HTMLElement>('.pr-bubble-help-toast-title');
        const descEl = pop.querySelector<HTMLElement>('.pr-bubble-help-toast-desc');
        if (titleEl) titleEl.textContent = translateText(title, this.lang);
        if (descEl) descEl.textContent = translateText(desc, this.lang);
        pop.dataset.kind = kind;
        const vw = window.innerWidth || document.documentElement.clientWidth || 390;
        const vh = window.innerHeight || document.documentElement.clientHeight || 720;
        const popW = pop.offsetWidth || Math.min(vw - 24, 340);
        const popH = pop.offsetHeight || 130;
        const r = btn.getBoundingClientRect();
        const pos = computeAnchoredPopoverPos(r, popW, popH, vw, vh);
        pop.style.left = `${pos.left}px`;
        pop.style.top = `${pos.top}px`;
        pop.style.setProperty('--arrow-x', `${pos.arrowX}px`);
        pop.classList.toggle('is-below', pos.placement === 'below');
        pop.classList.toggle('is-above', pos.placement === 'above');
        pop.classList.add('is-open');
        btn.classList.add('is-open');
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
        const ids = parseReviewIds(raw, this.library);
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
        return arr.map(normalizeLegacyBookmark).filter((bm) => validBookmark(bm) && bm.scope !== 'game');
      }
    } catch {
      // ignore
    }
    return [];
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
                    <span>· ${esc(formatRoundLabel(b.roundNo, b.honba))} · ${esc(b.turn)}순</span>
                    ${
                      b.sourceName
                        ? `<button type="button" class="pr-blunder-copy-src" data-copy-src="${esc(b.sourceName)}" title="파일명 복사" aria-label="파일명 복사"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>`
                        : ''
                    }
                  </div>
                  ${handHtml ? `<div class="pr-mini-hand">${handHtml}</div>` : ''}
                  <div class="pr-blunder-compare">
                    <span class="pr-move-box is-actual">
                      <span class="pr-muted">실제</span>
                      ${renderActionChip(b.actual)}
                    </span>
                    <span class="pr-muted">→</span>
                    <span class="pr-move-box is-best">
                      <span class="pr-muted">AI</span>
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
                      <span class="pr-pill is-${bm.mode === '3p' ? '3p' : '4p'}">${bm.mode === '3p' ? '3P' : '4P'}</span>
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
                        <span class="pr-muted">AI</span>
                        ${renderActionChip(snap.best)}
                      </span>
                    </div>
                  `
                      : ''
                  }
                  <div class="pr-blunder-actions">
                    <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-jump-bm-paipu="${esc(bm.paipu_id)}" data-jump-bm-model="${esc(snap.model_version || '')}" data-jump-bm-seat="${esc(bm.seat_id)}" data-jump-bm-r="${esc(bm.round_idx)}" data-jump-bm-s="${esc(bm.step_idx)}">해당 국면 열기</button>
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
      this.quizSessionLabel = '북마크 복습';
      this.quizSessionAnswered = 0;
      this.quizSessionCorrect = 0;
      this.quizStats = resetQuizStreak();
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
        this.quizSessionLabel = '북마크 복습';
        this.quizSessionAnswered = 0;
        this.quizSessionCorrect = 0;
        this.quizStats = resetQuizStreak();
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
        if (!removeLocalBookmarkById(id)) {
          this.showToast('북마크를 해제하지 못했습니다. 목록과 저장 공간을 확인해 주세요.');
          return;
        }
        this.showToast('북마크가 해제되었습니다.');
        this.render();
      });
    });

    document.querySelectorAll<HTMLButtonElement>('[data-copy-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.copySrc || '';
        if (!name) return;
        void navigator.clipboard?.writeText(name).then(
          () => this.showToast('파일명을 복사했어요.'),
          () => this.showToast(name),
        );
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
      this.quizSessionLabel = '악수 퀴즈';
      this.quizSessionAnswered = 0;
      this.quizSessionCorrect = 0;
      this.quizStats = resetQuizStreak();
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
        this.quizSessionLabel = '악수 퀴즈';
        this.quizSessionAnswered = 0;
        this.quizSessionCorrect = 0;
        this.quizStats = resetQuizStreak();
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

    // Build rich library-style game summaries for multi-select game picker
    const basePoolNoGame = this.filteredQuizDeck({ paipuId: 'all', paipuIds: undefined, sort: 'recent' });
    const countByPaipu = new Map<string, number>();
    for (const q of basePoolNoGame) {
      countByPaipu.set(q.paipuId, (countByPaipu.get(q.paipuId) ?? 0) + 1);
    }
    const enrichedRows = buildEnrichedReviewRows(this.allRecords, this.userNicknames, this.excludedStatsIds);
    const enrichedByPaipu = new Map<string, {
      paipuId: string;
      mode: GameMode;
      roundLen: 'single' | 'east' | 'hanchan' | 'unknown';
      platform: PlatformId;
      roomLabel: string;
      timeMs: number;
      myRank: number | null;
      myScore: number | null;
      myName: string;
      seatNames: string[];
      models: string[];
      sourceName: string;
    }>();
    for (const row of enrichedRows) {
      const pid = row.record.paipu_id;
      const prev = enrichedByPaipu.get(pid);
      const room = detectPaipuPlatformAndRoom({
        paipu_id: pid,
        paipu_url: row.record.payload.paipu_url,
        source_name: row.record.source_name,
        rule_disp: row.record.payload.rule_disp,
        title_disp: row.record.payload.title_disp,
      });
      const mv = row.record.model_version;
      if (!prev) {
        enrichedByPaipu.set(pid, {
          paipuId: pid,
          mode: row.mode,
          roundLen: row.roundLength,
          platform: row.platform,
          roomLabel: room.roomLabel || PLATFORM_LABELS[row.platform] || row.record.source_name,
          timeMs: row.dateMs || row.record.created_at,
          myRank: row.placement,
          myScore: row.seatScore,
          myName: row.seatName || '',
          seatNames: (row.record.payload.seats || []).map((s) => s.nickname || ''),
          models: mv ? [mv] : [],
          sourceName: row.record.source_name || pid,
        });
      } else if (mv && !prev.models.includes(mv)) {
        prev.models.push(mv);
      }
    }
    const availableGames = Array.from(
      new Map(
        basePool.map((b) => {
          const rich = enrichedByPaipu.get(b.paipuId);
          return [
            b.paipuId,
            {
              paipuId: b.paipuId,
              mode: rich?.mode ?? b.mode,
              roundLen: rich?.roundLen ?? ('hanchan' as const),
              roomLabel: rich?.roomLabel ?? b.sourceName,
              timeMs: rich?.timeMs ?? b.createdAt,
              myRank: rich?.myRank ?? null,
              myScore: rich?.myScore ?? null,
              myName: rich?.myName || b.seatName,
              seatNames: rich?.seatNames ?? [],
              models: rich?.models ?? [b.modelVersion],
              sourceName: rich?.sourceName ?? b.sourceName,
              matchCount: countByPaipu.get(b.paipuId) ?? 0,
            },
          ];
        }),
      ).values(),
    ).sort((a, b) => b.timeMs - a.timeMs);

    // Prune stale selections that no longer exist in availableGames
    const availGameIdSet = new Set(availableGames.map((g) => g.paipuId));
    for (const id of Array.from(this.quizSelectedPaipuIds)) {
      if (!availGameIdSet.has(id)) this.quizSelectedPaipuIds.delete(id);
    }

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
        label: '리치다마 판단',
        desc: '리치와 다마 선택이 갈린 국면',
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
        label: '텐파이 판단(멘젠)',
        desc: '멘젠 텐파이 유지 · 부수기 · 대기 판단',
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
        id: 'tenpai_furo',
        label: '텐파이 판단(후로)',
        desc: '후로 텐파이 유지 · 부수기 · 대기 판단',
        count: countFor({ category: 'tenpai_furo', severity: smartSceneSev({ category: 'tenpai_furo' }) }),
        tone: 'is-furo-tenpai',
        apply: () => {
          this.quizSource = baseSource;
          this.quizSevFilter = smartSceneSev({ category: 'tenpai_furo' });
          this.quizCatFilter = 'tenpai_furo';
          this.quizSitFilter = 'all';
          this.quizTurnFilter = 'all';
          this.quizSort = 'random';
        },
      },
      {
        id: 'defense',
        label: '리치 대응 · 수비',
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
      riichi: '리치다마 판단',
      riichi_keep: '텐파이 판단(멘젠)',
      tenpai_furo: '텐파이 판단(후로)',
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
      if (q.isTenpaiFuro) tags.push('<span class="pr-scene-pill is-furo-tenpai">후로 텐파이</span>');
      else if (this.quizCatFilter === 'riichi' && q.hasRiichiOption) {
        tags.push('<span class="pr-scene-pill is-riichi">리치다마</span>');
        if (q.hasTenpaiBreakOption) tags.push('<span class="pr-scene-pill is-call">텐파이 깨기</span>');
      } else if (q.hasRiichiOption && !q.hasTenpaiBreakOption) {
        tags.push('<span class="pr-scene-pill is-riichi">리치다마</span>');
      } else if (q.isRiichiKeep) {
        tags.push('<span class="pr-scene-pill is-riichi">멘젠 텐파이</span>');
      } else if (q.hasRiichiOption) {
        tags.push('<span class="pr-scene-pill is-riichi">리치다마</span>');
      }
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
      riichi: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(-35 12 12)"><rect x="2" y="8.5" width="20" height="7" rx="3.5"/><circle cx="12" cy="12" r="2.1" fill="#ef4444" stroke="none"/></g></svg>',
      riichi_keep: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
      tenpai_furo: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><polyline points="2 12 6 12 9 21 15 3 18 12 22 12"/></svg>',
      defense: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z"/></svg>',
      all_last: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><line x1="10.5" y1="3" x2="10.5" y2="18.2"/><path d="M10.5 4.2c2.2-1.2 4.3.9 6.6 0 1.1-.4 1.9-.9 2.4-1.3v6.8c-.6.5-1.4 1-2.4 1.3-2.3.8-4.4-1.2-6.6 0z" fill="currentColor" stroke-width="1.3"/><path d="M13.5 15.2c3.2.4 5.5 1.5 5.5 2.9 0 1.7-3.8 3.1-8.5 3.1S2 19.8 2 18.1c0-1.4 2.3-2.5 5.5-2.9"/></svg>',
      bookmarks: '<svg class="pr-qz-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    };

    const QUIZ_SESSION_KEY = 'pr_quiz_session_v1';
    const quizItemKey = (q: BlunderEntry) => `${q.reviewId}|${q.roundIdx}|${q.stepIdx}|${q.seat}`;
    const fmtQuizModel = (mv: string) => {
      const low = String(mv || '').toLowerCase();
      if (low.includes('prism')) return formatPrismLabel(low, 'short');
      if (low === 'miai-a') return 'Miai A';
      if (low === 'miai-3p-a') return 'Miai A 3P';
      if (low === 'miai-b') return 'Miai B';
      if (low === 'miai-3p-b') return 'Miai B 3P';
      if (low === 'miai-c') return 'Miai C';
      if (low === 'miai-3p-c') return 'Miai C 3P';
      if (low === 'miai-h') return 'Miai H';
      if (low.startsWith('pxr')) return low.includes('3p') ? 'PxR 3P' : 'PxR';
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
      detachActiveViewerIfLoaded();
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
              <button type="button" class="pr-quiz-preset-btn ${p.tone || ''}" data-qz-preset="${p.id}" title="${esc(p.desc)}" ${p.count === 0 ? 'disabled' : ''}>
                <div class="pr-qp-top">
                  <span class="pr-qp-ico">${QZ_ICONS[p.id] || ''}</span>
                  <strong class="pr-qp-title">${esc(p.label)}</strong>
                  <span class="pr-qp-cnt">${p.count}</span>
                </div>
              </button>
            `,
              )
              .join('')}
          </div>
          <p class="pr-qz-preset-note">리치다마 판단은 기본으로 순수 리치·다마 국면만 모아요. 텐파이 판단은 텐파이를 유지할지 부술지까지 포함해요.</p>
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
                ${(['all', 'discard', 'call', 'riichi', 'riichi_keep', 'tenpai_furo', 'agari', 'kita'] as const)
                  .map(
                    (k) =>
                      `<button type="button" class="pr-chip-btn ${this.quizCatFilter === k ? 'is-active' : ''}" data-qz-cat="${k}">${catLabels[k]}</button>`,
                  )
                  .join('')}
              </div>
              ${
                this.quizCatFilter === 'riichi'
                  ? `<label class="pr-qz-break-toggle is-inline">
                      <input type="checkbox" data-qz-toggle-break="1"${this.quizIncludeTenpaiBreak ? ' checked' : ''} />
                      <span>텐파이 깨는 판단도 포함</span>
                    </label>`
                  : ''
              }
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
              <span class="pr-qz-cell-lbl">정렬</span>
              <div class="pr-chip-row">
                ${(
                  [
                    ['random', '랜덤'],
                    ['loss', '손실 큰 순'],
                    ['recent', '최신순'],
                  ] as const
                )
                  .map(
                    ([k, lbl]) =>
                      `<button type="button" class="pr-chip-btn ${this.quizSort === k ? 'is-active' : ''}" data-qz-sort="${k}">${lbl}</button>`,
                  )
                  .join('')}
              </div>
            </div>

            ${
              availableModels.length > 1
                ? `
                  <div class="pr-qz-cell">
                    <span class="pr-qz-cell-lbl">모델</span>
                    <div class="pr-chip-row">
                      <button type="button" class="pr-chip-btn ${this.quizModelFilter === 'all' ? 'is-active' : ''}" data-qz-model="all">전체 모델</button>
                      ${availableModels
                        .map(
                          (mv) =>
                            `<button type="button" class="pr-chip-btn ${this.quizModelFilter === mv ? 'is-active' : ''}" data-qz-model="${esc(mv)}">${esc(fmtQuizModel(mv))}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                `
                : ''
            }

            ${
              availableGames.length > 1
                ? `
                  <div class="pr-qz-cell is-full">
                    <div class="pr-qz-game-head">
                      <span class="pr-qz-cell-lbl">대국 선택</span>
                      <div class="pr-chip-row">
                        <button type="button" class="pr-chip-btn ${this.quizSelectedPaipuIds.size === 0 ? 'is-active' : ''}" id="pr-qz-games-all">
                          전체 대국 (${availableGames.length})
                        </button>
                        <button type="button" class="pr-chip-btn ${this.quizGamePickerOpen || this.quizSelectedPaipuIds.size > 0 ? 'is-active' : ''}" id="pr-qz-games-toggle" aria-expanded="${this.quizGamePickerOpen ? 'true' : 'false'}">
                          ${
                            this.quizSelectedPaipuIds.size > 0
                              ? `선택된 대국 ${this.quizSelectedPaipuIds.size}개`
                              : '대국 고르기'
                          } ${this.quizGamePickerOpen ? '▴' : '▾'}
                        </button>
                        ${
                          this.quizSelectedPaipuIds.size > 0
                            ? `<button type="button" class="pr-chip-btn" id="pr-qz-games-clear">선택 해제</button>`
                            : ''
                        }
                      </div>
                    </div>
                    ${
                      this.quizGamePickerOpen
                        ? `
                          <div class="pr-qz-game-list" role="listbox" aria-multiselectable="true" aria-label="출제할 대국 선택">
                            ${availableGames
                              .map((g) => {
                                const selected = this.quizSelectedPaipuIds.has(g.paipuId);
                                const lenLbl = g.roundLen === 'single' ? '일국' : g.roundLen === 'east' ? '동풍' : '반장';
                                const dateLocale = this.lang === 'zh-tw' ? 'zh-TW' : this.lang === 'ja' ? 'ja-JP' : this.lang === 'en' ? 'en-US' : 'ko-KR';
                                const dtStr = g.timeMs
                                  ? new Date(g.timeMs).toLocaleString(dateLocale, {
                                      month: '2-digit',
                                      day: '2-digit',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      hourCycle: 'h23',
                                    })
                                  : '';
                                const rankTone =
                                  g.myRank === 1
                                    ? 1
                                    : g.mode === '3p'
                                      ? g.myRank === 2
                                        ? 3
                                        : 4
                                      : Math.min(4, Math.max(1, g.myRank ?? 3));
                                const rankHtml =
                                  g.myRank != null
                                    ? `<span class="pr-qz-g-rank is-r${rankTone}">${g.myRank}위</span>`
                                    : '';
                                const scoreHtml =
                                  g.myScore != null
                                    ? `<span class="pr-qz-g-score">${g.myScore.toLocaleString()}</span>`
                                    : '';
                                const oppsStr = g.seatNames
                                  .filter((n) => n && n !== g.myName)
                                  .slice(0, 3)
                                  .join(' · ');
                                return `
                                  <button type="button" class="pr-qz-game-card${selected ? ' is-selected' : ''}" data-qz-game-id="${esc(g.paipuId)}" aria-selected="${selected ? 'true' : 'false'}">
                                    <span class="pr-qz-g-check" aria-hidden="true">${selected ? '✓' : ''}</span>
                                    <div class="pr-qz-g-body">
                                      <div class="pr-qz-g-top">
                                        <span class="pr-pill is-${g.mode}">${g.mode.toUpperCase()} · ${lenLbl}</span>
                                        ${rankHtml}
                                        ${scoreHtml}
                                        <strong class="pr-qz-g-room">${esc(g.roomLabel)}</strong>
                                        <span class="pr-qz-g-cnt">${g.matchCount}문제</span>
                                      </div>
                                      <div class="pr-qz-g-sub">
                                        ${dtStr ? `<span>${esc(dtStr)}</span>` : ''}
                                        ${oppsStr ? `<span>vs ${esc(oppsStr)}</span>` : ''}
                                        <span class="pr-qz-g-models">${g.models.map((mv) => esc(fmtQuizModel(mv))).join(' · ')}</span>
                                      </div>
                                    </div>
                                  </button>
                                `;
                              })
                              .join('')}
                          </div>
                        `
                        : ''
                    }
                  </div>
                `
                : ''
            }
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
          this.quizStats = resetQuizStreak();
          this.quizModelFilter = 'all';
          this.quizPaipuFilter = 'all';
          this.quizSelectedPaipuIds.clear();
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
        this.quizStats = resetQuizStreak();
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
      document.querySelectorAll<HTMLInputElement>('[data-qz-toggle-break]').forEach((cb) => {
        cb.addEventListener('change', () => {
          this.quizIncludeTenpaiBreak = cb.checked;
          try {
            localStorage.setItem('pr_quiz_include_tenpai_break', cb.checked ? '1' : '0');
          } catch {
            // ignore
          }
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
      document.querySelectorAll<HTMLButtonElement>('[data-qz-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizSort = (btn.dataset.qzSort as 'random' | 'loss' | 'recent') || 'random';
          void this.renderQuiz();
        });
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-model]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.quizModelFilter = btn.dataset.qzModel || 'all';
          void this.renderQuiz();
        });
      });
      document.getElementById('pr-qz-games-all')?.addEventListener('click', () => {
        this.quizSelectedPaipuIds.clear();
        this.quizPaipuFilter = 'all';
        this.quizGamePickerOpen = false;
        void this.renderQuiz();
      });
      document.getElementById('pr-qz-games-toggle')?.addEventListener('click', () => {
        this.quizGamePickerOpen = !this.quizGamePickerOpen;
        void this.renderQuiz();
      });
      document.getElementById('pr-qz-games-clear')?.addEventListener('click', () => {
        this.quizSelectedPaipuIds.clear();
        this.quizPaipuFilter = 'all';
        void this.renderQuiz();
      });
      document.querySelectorAll<HTMLButtonElement>('[data-qz-game-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const gid = btn.dataset.qzGameId;
          if (!gid) return;
          this.quizPaipuFilter = 'all';
          if (this.quizSelectedPaipuIds.has(gid)) this.quizSelectedPaipuIds.delete(gid);
          else this.quizSelectedPaipuIds.add(gid);
          void this.renderQuiz();
        });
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
                  <span>${esc(q.turn)}순 · ${esc(q.seatName)}</span>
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
            <span class="pr-qz-hud-spot">${esc(formatRoundLabel(item.roundNo, item.honba))} ${esc(item.turn)}순 · ${esc(item.seatName)}</span>
            ${renderSceneBadges(item)}
            <span class="pr-qz-hud-score"><span class="pr-qz-score-lbl">정답 </span><strong id="pr-qz-acc">${acc}</strong> · <span class="pr-qz-score-lbl">연속 </span><strong id="pr-qz-streak">${this.quizStats.streak}</strong><span class="pr-qz-streak-suf">연속</span><span class="pr-qz-best-wrap"> · 최고 <strong id="pr-qz-best">${this.quizStats.bestStreak}</strong></span></span>
          </div>
          <div class="pr-row-actions">
            ${
              this.quizCatFilter === 'riichi'
                ? `<button type="button" class="pr-btn pr-btn-sm ${this.quizIncludeTenpaiBreak ? 'pr-btn-primary' : ''}" id="pr-qz-hud-toggle-break" title="켜면 텐파이 깨는 선택지가 있는 리치다마 국면도 포함해요">텐파이 깨기 ${this.quizIncludeTenpaiBreak ? '포함' : '제외'}</button>`
                : ''
            }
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
      detachActiveViewerIfLoaded();
      this.quizStage = 'setup';
      this.quizPickerOpen = false;
      void this.renderQuiz();
    });

    document.getElementById('pr-qz-hud-toggle-break')?.addEventListener('click', () => {
      this.quizIncludeTenpaiBreak = !this.quizIncludeTenpaiBreak;
      try {
        localStorage.setItem('pr_quiz_include_tenpai_break', this.quizIncludeTenpaiBreak ? '1' : '0');
      } catch {
        // ignore
      }
      const nextDeck = this.filteredQuizDeck();
      if (!nextDeck.length) {
        this.showToast('순수 리치다마 문제가 없어 텐파이 깨기 포함을 유지해요.');
        this.quizIncludeTenpaiBreak = true;
        try {
          localStorage.setItem('pr_quiz_include_tenpai_break', '1');
        } catch {
          // ignore
        }
        return;
      }
      this.quizDeck = nextDeck;
      this.quizIdx = 0;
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

    const { mountLocalReviewViewer } = await loadViewerBridge();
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
    opts?: { skipHistory?: boolean; extraCompanions?: ReviewResultV1[] },
  ): Promise<void> {
    const prevView = this.view;
    if (prevView !== 'viewer') {
      this.prevViewBeforeNav = prevView;
    }
    if (prevView === 'play') {
      this.livePlay?.unmount();
    }
    if (prevView === 'editor') {
      this.scenarioEditor?.unmount();
    }
    this.activeViewerArgs = { review, focusSeat, roundIdx: jump?.roundIdx, stepIdx: jump?.stepIdx };
    this.view = 'viewer';
    this.updateNavBadges();
    this.root.innerHTML = `<div class="pr-viewer-wrap" id="pr-viewer-mount"></div>`;
    const mount = document.getElementById('pr-viewer-mount')!;

    // Find companion reviews for the exact same paipu_id in IndexedDB (for side-by-side multi-model comparison!)
    const companions: ReviewResultV1[] = [];
    const seenCompMvs = new Set<string>([review.model_version.toLowerCase()]);
    if (opts?.extraCompanions?.length) {
      for (const c of opts.extraCompanions) {
        const k = c.model_version.toLowerCase();
        if (!seenCompMvs.has(k)) {
          seenCompMvs.add(k);
          companions.push(c);
        }
      }
    }
    for (const item of this.library) {
      if (item.paipu_id === review.paipu_id && !seenCompMvs.has(item.model_version.toLowerCase())) {
        const full = await loadLibraryReview(item.id);
        if (full) {
          seenCompMvs.add(full.payload.model_version.toLowerCase());
          companions.push(full.payload);
        }
      }
    }

    try {
      const { mountLocalReviewViewer } = await loadViewerBridge();
      const shouldPush = !opts?.skipHistory && prevView !== 'viewer';
      if (shouldPush) {
        this.currentHistoryIdx += 1;
      }
      await mountLocalReviewViewer({
        container: mount,
        review,
        focusSeat,
        roundIdx: jump?.roundIdx,
        stepIdx: jump?.stepIdx,
        companions,
        pushHistory: shouldPush,
        historyState: { view: 'viewer', idx: this.currentHistoryIdx },
        getLang: () => this.lang,
        showToast: this.showToast,
        onBack: () => this.navigateBackFromViewer(),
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
