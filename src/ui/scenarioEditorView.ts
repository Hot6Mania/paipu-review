/**
 * Zero-Flicker Dual-Mode Viewport-Fit Scenario Studio ('국면 제작기' v5).
 * - Persistent shell + surgical partial DOM patching + pre-decoded bitmap tile cache (0 flicker)
 * - Dual Mode: '자유 편집' (Free Snapshot) + '실전 진행' (Miai-style Turn-by-Turn Builder)
 * - Live bidirectional inline shorthand in the self hand bar (`234067m3456p067s` -> instant `?` slots)
 * - Opponent hand '비공개 상태로 두기' / '채워넣기' + random shuffle / riichi tenpai
 * - 170ms press-and-hold 4-direction Radial Furo Lever + touch/click aware hint
 * - Mobile 3-state PIP / translucent glass toast dock + always-visible 동풍/반장 toggle
 * - Labeled Undo/Redo history timeline + Multi-AI review + Play-On + Tenhou JSON / tenhou.net/6/
 */

import { sortMjaiTiles } from '../engines/boardEdit.ts';
import type { GameMode, MjaiEvent, ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import { parseMjaiJsonlText } from '../parsers/mjai.ts';
import { tileKind } from '../play/riichiGame.ts';
import { getAiColorPrefs } from '../storage/aiColors.ts';
import { getSavedLang, translateDomTree, translateText } from './i18n.ts';
function formatScenarioDateTime(ts: number): string {
  const lang = getSavedLang();
  const locale = lang === 'zh-tw' ? 'zh-TW' : lang === 'ja' ? 'ja-JP' : lang === 'en' ? 'en-US' : 'ko-KR';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(ts));
}
import {
  clearScenarioDraft,
  clearScenarioHistory,
  defaultScenarioTitle,
  deleteScenarioHistory,
  deleteScenarioPreset,
  hasAnyScenarioContent,
  listSavedScenarios,
  listScenarioHistory,
  loadScenarioDraft,
  recordScenarioHistory,
  renameScenarioPreset,
  saveScenarioDraft,
  saveScenarioPreset,
  type SavedScenarioPresetWithAi,
  type ScenarioAiSummary,
  type ScenarioDraft,
  type ScenarioHistoryReason,
  type ScenarioHistoryRecord,
} from '../storage/savedScenarios.ts';
import type { ScenarioSavedAiEval, ScenarioSavedAiState } from '../storage/scenarioCodec.ts';
import {
  derivePlaythroughState,
  getAvailablePlaythroughActions,
  resolveHeroDiscardFromHand,
  rewindPlaythroughToDiscard,
  stepPlaythroughDiscard,
  type PlaythroughState,
} from '../editor/scenarioPlaythrough.ts';
import {
  getTileCycleCandidates,
  nextCycleTile,
  parseTileCycleKey,
} from '../editor/tileKeyboardCycle.ts';
import {
  buildScenarioAiTargets,
  buildSnapshotReviewResult,
  evaluateScenarioWithModels,
  type ScenarioAiEvalItem,
  type ScenarioAiTarget,
} from '../editor/scenarioReviewRunner.ts';
import { formatShorthandTiles, formatTileCodeZ, parseShorthandTiles } from '../editor/scenarioShorthand.ts';
import { importScenarioFromEvents, synthesizeScenarioEvents } from '../editor/scenarioSynthesizer.ts';
import {
  buildTenhouViewerUrl,
  exportScenarioToTenhouJson,
  unwrapTenhouUrlInput,
} from '../editor/scenarioTenhouExport.ts';
import {
  createBlankScenario,
  defaultStartScore,
  nextScenarioId,
  pnumForMode,
  relativeSeatLabel,
  seatWindChar,
  seatWindKanji,
  type MeldType,
  type ScenarioMeld,
  type ScenarioSnapshot,
  type ScenarioSynthesizeResult,
  type TurnKind,
  type WindCode,
} from '../editor/scenarioTypes.ts';
import {
  advanceOneRoundTurn,
  autoFixScenario,
  autoSyncHeroTurnKind,
  baseTileCode,
  computeFuroAvailablePool,
  convertScenarioMode,
  evictUnpinnedOpponentTile,
  expectedConcealedCount,
  isOpenMeld,
  rewindOneRoundTurn,
  setSeatRiichiWithStick,
  validateScenario,
} from '../editor/scenarioValidator.ts';
import {
  attachFuroLeverHandlers,
  buildFuroDirectionOptions,
  renderFuroOptionPreview,
  type FuroDir,
  type FuroDirOption,
  type FuroLeverAction,
} from './furoRadialLever.ts';
import { openNanikiruShareModal, type NanikiruModelRec, type NanikiruSnapshot } from './nanikiruShare.ts';
import { openPhotoImportModal, type PhotoImportApplyPayload } from './photoImportModal.ts';
import { mountPhotoRefViewer, type PhotoRefViewerHandle } from './photoRefViewer.ts';
import type { PhotoRefContext } from '../vision/mahjongYoloTypes.ts';
import { alignHorizontalScrollContainer, captureHorizontalScrollMap, restoreHorizontalScrollMap } from './uiUtils.ts';

export interface ScenarioEditorCallbacks {
  getModels: () => StoredModelMeta[];
  getPlayerName: () => string;
  onSwitchToPaipuReview: () => void;
  onGoToModels: () => void;
  canReturnToViewer?: () => boolean;
  onReturnToViewer?: () => void;
  onPlayFromScenario: (req: {
    mode: GameMode;
    events: MjaiEvent[];
    seatNames: string[];
    humanSeat: number;
    roundType: 1 | 2 | 3;
    shuffleHiddenOpponents?: boolean;
    reviewStartStep?: number;
  }) => void;
  onOpenInViewer: (primary: ReviewResultV1, companions: ReviewResultV1[], focusSeat: number) => void;
  onSaveToLibrary: (reviews: ReviewResultV1[], focusSeat: number) => Promise<void>;
  showToast: (msg: string) => void;
}

type DockTab = 'position' | 'round' | 'result';
type EditMode = 'free' | 'playthrough';
type MobileDockState = 'balanced' | 'collapsed' | 'expanded';
type CenterPopoverState =
  | null
  | { kind: 'round' }
  | { kind: 'sticks' }
  | { kind: 'score'; seat: number };

type EditorCursor =
  | { kind: 'hand'; slotIdx: number | null; target: 'hand' | 'drawn' }
  | { kind: 'river_add'; seat: number }
  | { kind: 'river_tile'; seat: number; tileId: string; callerSeat: number }
  | { kind: 'meld_add'; seat: number }
  | { kind: 'meld_edit'; seat: number; meldId: string }
  | { kind: 'dora' }
  | { kind: 'kita'; seat: number }
  | { kind: 'opp_hand'; seat: number };

interface HistoryEntry {
  snapshot: ScenarioSnapshot;
  label: string;
  at: number;
}

const COMPASS_WIND = ['東', '南', '西', '北'];
const ROUND_WINDS: WindCode[] = ['E', 'S', 'W', 'N'];
const WIND_KO: Record<WindCode, string> = { E: '동', S: '남', W: '서', N: '북' };

const TENBO_HONBA_SVG = `<svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="6.4" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="6.4" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="6.6" r="1.15" fill="#0f172a"/></svg>`;
const TENBO_RIICHI_SVG = `<svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="13" cy="5" r="2.35" fill="#dc2626"/></svg>`;

function fmtScoreMiai(val: number): string {
  const n = Number(val || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const hi = Math.floor(abs / 100);
  const lo = String(abs % 100).padStart(2, '0');
  return `${sign}${hi}<small>${lo}</small>`;
}

const ICO = {
  save: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
  ai: `<svg class="pr-ed-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2v4"/><path d="m16.2 7.8 2.9-2.9"/><path d="M18 12h4"/><path d="m16.2 16.2 2.9 2.9"/><path d="M12 18v4"/><path d="m4.9 19.1 2.9-2.9"/><path d="M2 12h4"/><path d="m4.9 4.9 2.9 2.9"/><circle cx="12" cy="12" r="3"/></svg>`,
  play: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  viewer: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  image: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  camera: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>`,
  lobby: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>`,
  copy: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  download: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  upload: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`,
  external: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`,
  fix: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/></svg>`,
  riichiTilt: `<svg class="pr-ed-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="10" rx="2"/><circle cx="12" cy="13" r="1.6" fill="currentColor"/></svg>`,
  undo: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"/></svg>`,
  trash: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`,
  redo: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13"/></svg>`,
  history: `<svg class="pr-ed-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>`,
  spin: `<svg class="pr-ed-ico is-spin" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56"/></svg>`,
};

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
  } catch {
    // ignore
  }
  return (navigator.maxTouchPoints ?? 0) > 0;
}

function tileSvgCode(tc: string): string {
  if (tc === '5mr') return '0m';
  if (tc === '5pr') return '0p';
  if (tc === '5sr') return '0s';
  return tc;
}

function resolveTileImgSrc(tc: string): string {
  const code = tileSvgCode(tc);
  const w = typeof window !== 'undefined'
    ? (window as unknown as { HoloPortal?: { tiles?: { getTileUrl?: (c: string) => string } } })
    : null;
  const cached = w?.HoloPortal?.tiles?.getTileUrl?.(code);
  return cached || `/portal/tiles/${encodeURIComponent(code)}.svg`;
}

const MJ_BACK_SVG = `<svg class="mj-svg" viewBox="0 0 60 84" aria-hidden="true"><rect x="1.5" y="1.5" width="57" height="81" rx="7" fill="#2c7056" stroke="#1c4a38" stroke-width="2.4"/><rect x="6" y="6" width="48" height="72" rx="4.5" fill="#378466" stroke="#53a484" stroke-width="1.4"/><rect x="11.5" y="11.5" width="37" height="61" rx="3" fill="none" stroke="rgba(255,255,255,0.2)" stroke-width="1"/></svg>`;
const MJ_UNKNOWN_SVG = `<svg class="mj-svg" viewBox="0 0 60 84" aria-hidden="true"><rect x="1.5" y="1.5" width="57" height="81" rx="7" fill="#312e81" stroke="#f59e0b" stroke-width="3"/><text x="30" y="57" text-anchor="middle" font-size="44" font-weight="800" fill="#fde68a" font-family="sans-serif">?</text></svg>`;

function renderRvTile(
  tc: string,
  size: 'rv' | 'opp' | 'hd' | 'ml' | 'cm' | 'dora' | 'xs' = 'rv',
  extraCls = '',
  attrs = '',
): string {
  if (tc === 'back') {
    return `<span class="mj-tile-svg ${size} is-back${extraCls ? ` ${extraCls}` : ''}"${attrs}>${MJ_BACK_SVG}</span>`;
  }
  if (tc === '?') {
    return `<span class="mj-tile-svg ${size} is-unknown${extraCls ? ` ${extraCls}` : ''}"${attrs} title="미확인 패 · 클릭해 직접 고치거나 그대로 AI 분석을 실행할 수 있어요">${MJ_UNKNOWN_SVG}</span>`;
  }
  const src = resolveTileImgSrc(tc);
  const zLbl = formatTileCodeZ(tc);
  return `<span class="mj-tile-svg ${size}${extraCls ? ` ${extraCls}` : ''}"${attrs} title="${esc(zLbl)}"><img class="mj-tile-img" src="${src}" alt="${esc(zLbl)}" width="45" height="60" decoding="sync" draggable="false" /></span>`;
}

function renderPalTile(tc: string, sizeCls = 'is-sm'): string {
  const src = resolveTileImgSrc(tc);
  const zLbl = formatTileCodeZ(tc);
  return `<span class="pr-ed-tile ${sizeCls}" title="${esc(zLbl)}"><img src="${src}" alt="${esc(zLbl)}" decoding="sync" draggable="false" /></span>`;
}

function modelColorForVersion(mv: string): string {
  const c = getAiColorPrefs();
  const low = String(mv || '').toLowerCase();
  if (low.includes('pxr')) return c.pxr;
  if (low.includes('prism')) return c.prism;
  if (low.endsWith('-a')) return c.miaiA;
  if (low.endsWith('-c')) return c.miaiC;
  if (low.endsWith('-h')) return c.miaiH;
  if (low.includes('miai')) return c.miaiB;
  return c.prism;
}

function normalizeActionKey(act: string): string {
  const s = String(act || '').trim();
  const low = s.toLowerCase();
  if (low === 'reach' || low === 'riichi') return 'riichi';
  if (low.startsWith('reach:')) return `riichi:${s.slice(6).trim()}`;
  if (low.startsWith('riichi:')) return `riichi:${s.slice(7).trim()}`;
  if (low.startsWith('dahai:')) return s.slice(6).trim();
  if (low.startsWith('discard:')) return s.slice(8).trim();
  return s;
}

function extractRiichiTile(act: string): string {
  const s = String(act || '').trim();
  const low = s.toLowerCase();
  if (low.startsWith('riichi:')) return s.slice(7).trim();
  if (low.startsWith('reach:')) return s.slice(6).trim();
  return '';
}

function isRiichiAction(act: string): boolean {
  const low = String(act || '').trim().toLowerCase();
  return low === 'riichi' || low === 'reach' || low.startsWith('riichi:') || low.startsWith('reach:');
}

function fmtActionTilesZ(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const toks = s.match(/(?:5[mps]r|r5[mps]|[0-9][mps]|[1-7]z|[ESWNPFC])/gi);
  if (toks && toks.length > 0) {
    return toks.map((t) => formatTileCodeZ(t)).filter(Boolean).join(' ');
  }
  return formatTileCodeZ(s);
}

function fmtActionKo(act: string): string {
  const s = String(act || '').trim();
  if (!s) return '-';
  const low = s.toLowerCase();
  const rTile = extractRiichiTile(s);
  if (rTile) return `리치 ${formatTileCodeZ(rTile)}`;
  if (low === 'riichi' || low === 'reach') return '리치';
  if (low.startsWith('dahai:')) return formatTileCodeZ(s.slice(6).trim()) || '-';
  if (low.startsWith('discard:')) return formatTileCodeZ(s.slice(8).trim()) || '-';
  if (low === 'tsumo' || low === 'hora_tsumo') return '쯔모';
  if (low === 'ron' || low === 'hora_ron') return '론';
  if (low === 'hora' || low === 'agari') return '화료';
  if (low === 'skip' || low === 'pass' || low === 'none') return '스킵';
  if (low === 'kita' || low === 'nukidora' || low.startsWith('kita:') || low.startsWith('nukidora:')) return '북빼기';
  if (low === 'kyushu') return '구종구패';
  if (low === 'ryukyoku') return '유국';
  const colonIdx = s.indexOf(':');
  const prefix = (colonIdx >= 0 ? s.slice(0, colonIdx) : s).toLowerCase();
  const rest = colonIdx >= 0 ? s.slice(colonIdx + 1).trim() : '';
  const restFmt = fmtActionTilesZ(rest);
  if (prefix === 'chi' || prefix === 'chi_low' || prefix === 'chi_mid' || prefix === 'chi_high') {
    return restFmt ? `치 ${restFmt}` : '치';
  }
  if (prefix === 'pon') return restFmt ? `퐁 ${restFmt}` : '퐁';
  if (prefix === 'daiminkan') return restFmt ? `대명깡 ${restFmt}` : '대명깡';
  if (prefix === 'ankan') return restFmt ? `암깡 ${restFmt}` : '암깡';
  if (prefix === 'kakan') return restFmt ? `가깡 ${restFmt}` : '가깡';
  if (prefix === 'kan') return restFmt ? `깡 ${restFmt}` : '깡';
  return formatTileCodeZ(s);
}

function actionBaseTile(act: string): string {
  const s = String(act || '').trim();
  const low = s.toLowerCase();
  const rTile = extractRiichiTile(s);
  if (rTile) return rTile;
  if (low.startsWith('dahai:')) return s.slice(6).trim();
  if (low.startsWith('discard:')) return s.slice(8).trim();
  if (/^(chi|pon|daiminkan|ankan|kakan|kan|skip|pass|none|ron|tsumo|hora|agari|kita|nukidora|kyushu|ryukyoku|riichi|reach)(?:$|:|_)/i.test(s)) {
    return '';
  }
  return s;
}

function resolveMeldSidePos(meld: ScenarioMeld, ownerSeat: number, pnum: 3 | 4): 'left' | 'mid' | 'right' | null {
  if (meld.type === 'ankan') return null;
  if (meld.type === 'chi') return 'left';
  const fs = meld.fromSeat;
  if (fs == null || fs === ownerSeat) return 'left';
  const diff = (fs - ownerSeat + pnum) % pnum;
  if (pnum === 3) return diff === 1 ? 'right' : 'left';
  if (diff === 1) return 'right';
  if (diff === 2) return 'mid';
  return 'left';
}

function renderRvMeld(
  meld: ScenarioMeld,
  ownerSeat: number,
  pnum: 3 | 4,
  size: 'opp' | 'ml' = 'opp',
  isSelected = false,
): string {
  const sidePos = resolveMeldSidePos(meld, ownerSeat, pnum);
  let inner = '';
  if (meld.type === 'ankan') {
    const t = meld.tiles[0] || '1m';
    inner = `${renderRvTile('back', size)}${renderRvTile(meld.tiles[1] || t, size)}${renderRvTile(meld.tiles[2] || t, size)}${renderRvTile('back', size)}`;
  } else {
    const called = meld.called || meld.tiles[0];
    const others = [...meld.tiles];
    const ci = others.indexOf(called);
    if (ci >= 0) others.splice(ci, 1);

    if (meld.type === 'kakan') {
      const added = meld.addedTile || others.pop() || called;
      const rem = others.slice(0, 2);
      const stack = `<span class="rv-kakan-stack">${renderRvTile(added, size, 'is-side')}${renderRvTile(called, size, 'is-side')}</span>`;
      if (sidePos === 'right') inner = `${rem.map((x) => renderRvTile(x, size)).join('')}${stack}`;
      else if (sidePos === 'mid') inner = `${renderRvTile(rem[0] || called, size)}${stack}${renderRvTile(rem[1] || called, size)}`;
      else inner = `${stack}${rem.map((x) => renderRvTile(x, size)).join('')}`;
    } else {
      const sideHtml = renderRvTile(called, size, 'is-side');
      if (sidePos === 'right') {
        inner = `${others.map((x) => renderRvTile(x, size)).join('')}${sideHtml}`;
      } else if (sidePos === 'mid') {
        const mid = Math.floor(others.length / 2);
        inner = `${others.slice(0, mid).map((x) => renderRvTile(x, size)).join('')}${sideHtml}${others.slice(mid).map((x) => renderRvTile(x, size)).join('')}`;
      } else {
        inner = `${sideHtml}${others.map((x) => renderRvTile(x, size)).join('')}`;
      }
    }
  }
  return `<button type="button" class="rv-meld pr-ed-clickable-meld${isSelected ? ' is-ed-sel' : ''}" data-ed-meld-seat="${ownerSeat}" data-ed-meld-id="${esc(meld.id)}" title="클릭해 후로 위치·순서 조정">${inner}</button>`;
}

function defaultCallerSeat(discarderSeat: number, heroSeat: number, pnum: 3 | 4): number {
  if (discarderSeat !== heroSeat) return heroSeat;
  return (discarderSeat + 1) % pnum;
}

function meldTileUnits(m: ScenarioMeld): number {
  if (m.type === 'ankan' || m.type === 'daiminkan') return 4.45;
  if (m.type === 'kakan') return 3.65;
  return 3.55;
}

export class ScenarioEditorController {
  private readonly cb: ScenarioEditorCallbacks;
  private container: HTMLElement | null = null;
  private shellMounted = false;
  private resizeObs: ResizeObserver | null = null;
  private resizeHandler: (() => void) | null = null;
  private lastRvScale = '';

  // Zone HTML signature caches for zero-flicker surgical DOM patching
  private prevSigs = {
    head: '',
    stageTag: '',
    centerPop: '',
    stageControls: '',
    board: '',
    selfLegLeft: '',
    selfLegRight: '',
    selfRow: '',
    mobHandle: '',
    dockTabs: '',
    cursorBar: '',
    keypadKey: '',
    ctx: '',
    round: '',
    result: '',
    foot: '',
    modals: '',
  };

  private snapshot: ScenarioSnapshot = createBlankScenario('4p');
  /** Original MJAI event prefix when imported from a real paipu/match, used to preserve real 手順 on synthesis. */
  private sourceEvents: MjaiEvent[] | null = null;
  private history: HistoryEntry[] = [];
  private historyIdx = 0;
  private modeStash: Partial<Record<GameMode, ScenarioSnapshot>> = {};
  private modeSwitchPristine = false;

  // Lobby vs Editor view state + Photo reference comparison viewer
  private viewMode: 'lobby' | 'editor' = 'lobby';
  private lobbyTab: 'history' | 'saved' = 'history';
  private photoRef: PhotoRefContext | null = null;
  private photoRefHandle: PhotoRefViewerHandle | null = null;

  // Dual-mode + One-screen permanent dock state
  private editMode: EditMode = 'free';
  private dockTab: DockTab = 'position';
  private mobileDockState: MobileDockState = 'balanced';
  private mobileBoardPct = 44;
  private cursor: EditorCursor = { kind: 'hand', slotIdx: null, target: 'hand' };
  private centerPopover: CenterPopoverState = null;
  private scoreFocusSeat: number | null = null;
  private revealOppHands = false;
  private riverInputTsumogiri = false;
  private riverInputRiichi = false;
  private keypadFocusTile: string | null = null;
  private shorthandTimer: number | null = null;
  private draftSaveTimer: number | null = null;
  private historyAutoSaveTimer: number | null = null;
  private activeSessionHistoryId: string | null = null;
  private resumeDraftBanner: ScenarioDraft | null = null;

  // Hybrid Furo Lever state
  private furoBaseTile = '5p';
  private furoUseRed = false;
  private furoTapAction: FuroLeverAction | null = null;
  private pendingChiRiver: { fromSeat: number; riverTileId: string; tile: string } | null = null;
  private replacingMeld: { seat: number; meldId: string } | null = null;

  // Menus & Modals
  private historyMenuOpen = false;
  private presetsModalOpen = false;
  private presetsModalTab: 'history' | 'saved' = 'history';
  private importModalOpen = false;
  private valBarExpanded = false;
  private saveTitleDraft = '';
  private importTextDraft = '';

  // AI evaluation state
  private selectedTargetKeys = new Set<string>();
  private aiRunning = false;
  private aiProgressText = '';
  private aiResults: ScenarioAiEvalItem[] = [];
  private aiSynth: ScenarioSynthesizeResult | null = null;
  private aiFocusModelIdx = 0;

  private keyHandler: ((ev: KeyboardEvent) => void) | null = null;
  private outsidePopHandler: ((ev: PointerEvent) => void) | null = null;
  private unloadHandler: (() => void) | null = null;
  private visHandler: (() => void) | null = null;

  constructor(cb: ScenarioEditorCallbacks) {
    this.cb = cb;
    // Always restore previous in-progress draft if non-empty so work is NEVER lost on refresh/tab switch;
    // otherwise start from a completely blank board (no pre-filled sample tiles).
    const prevDraft = loadScenarioDraft();
    if (prevDraft && hasAnyScenarioContent(prevDraft.snapshot)) {
      this.snapshot = structuredClone(prevDraft.snapshot);
      this.editMode = prevDraft.editMode;
      this.revealOppHands = prevDraft.revealOppHands;
      this.activeSessionHistoryId = prevDraft.activeHistoryId ?? null;
      this.resetHistory('자동 복원된 국면');
      this.restoreSavedAiState(prevDraft.aiState, false);
      this.resumeDraftBanner = null;
    } else {
      this.snapshot = createBlankScenario('4p');
      this.resetHistory('빈 국면');
      this.resumeDraftBanner = null;
    }
    this.syncDefaultTargets();
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.shellMounted = false;
    this.resetPrevSigs();
    // Kick off bitmap tile pre-decode so every tile paints in 0ms without white flash
    const w = typeof window !== 'undefined'
      ? (window as unknown as { HoloPortal?: { tiles?: { preloadTiles?: () => Promise<void> } } })
      : null;
    void w?.HoloPortal?.tiles?.preloadTiles?.();
    this.syncDefaultTargets();
    this.attachKeyHandler();
    this.attachOutsidePopHandler();
    this.attachUnloadGuards();
    this.render();
  }

  unmount(): void {
    if (this.shorthandTimer !== null) {
      window.clearTimeout(this.shorthandTimer);
      this.shorthandTimer = null;
    }
    if (this.draftSaveTimer !== null) {
      window.clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
    }
    if (this.historyAutoSaveTimer !== null) {
      window.clearTimeout(this.historyAutoSaveTimer);
      this.historyAutoSaveTimer = null;
    }
    if (hasAnyScenarioContent(this.snapshot)) {
      this.persistDraftNow();
      this.recordCurrentScenario('auto');
    }
    this.detachKeyHandler();
    this.detachOutsidePopHandler();
    this.detachUnloadGuards();
    this.disconnectBoardScaler();
    this.photoRefHandle?.destroy();
    this.photoRefHandle = null;
    this.centerPopover = null;
    this.shellMounted = false;
    this.container = null;
  }

  /** Keep the editor canvas open (used when returning from Play-On back to the edited position). */
  openEditorCanvas(): void {
    this.viewMode = 'editor';
    this.shellMounted = false;
    this.resetPrevSigs();
    if (this.container) this.render();
  }

  private attachOutsidePopHandler(): void {
    this.detachOutsidePopHandler();
    this.outsidePopHandler = (ev: PointerEvent) => {
      if (!this.centerPopover) return;
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('.pr-ed-cpop')) return;
      if (
        target.closest('[data-ed-pop-round]') ||
        target.closest('[data-ed-pop-sticks]') ||
        target.closest('[data-ed-pop-score]')
      ) {
        return;
      }
      this.centerPopover = null;
      this.render();
    };
    document.addEventListener('pointerdown', this.outsidePopHandler, true);
  }

  private detachOutsidePopHandler(): void {
    if (this.outsidePopHandler) {
      document.removeEventListener('pointerdown', this.outsidePopHandler, true);
      this.outsidePopHandler = null;
    }
  }

  private attachUnloadGuards(): void {
    this.detachUnloadGuards();
    this.unloadHandler = () => {
      if (hasAnyScenarioContent(this.snapshot)) {
        this.persistDraftNow();
        this.recordCurrentScenario('auto');
      }
    };
    this.visHandler = () => {
      if (document.visibilityState === 'hidden' && hasAnyScenarioContent(this.snapshot)) {
        this.persistDraftNow();
        this.recordCurrentScenario('auto');
      }
    };
    window.addEventListener('beforeunload', this.unloadHandler);
    document.addEventListener('visibilitychange', this.visHandler);
  }

  private detachUnloadGuards(): void {
    if (this.unloadHandler) {
      window.removeEventListener('beforeunload', this.unloadHandler);
      this.unloadHandler = null;
    }
    if (this.visHandler) {
      document.removeEventListener('visibilitychange', this.visHandler);
      this.visHandler = null;
    }
  }

  private buildCurrentAiState(): ScenarioSavedAiState | null {
    if (!this.aiResults.length) return null;
    const evals: ScenarioSavedAiEval[] = this.aiResults.map((item) => {
      const r = item.response;
      return {
        modelKey: item.target.key,
        modelId: item.target.model.id,
        modelVersion: item.target.modelVersion,
        engine: item.target.engine,
        label: item.target.label,
        shortLabel: item.target.shortLabel,
        bot: item.target.bot,
        ok: Boolean(r?.ok),
        elapsed_ms: Number(r?.elapsed_ms || 0),
        best: String(r?.best || ''),
        candidates: Array.isArray(r?.candidates) ? r.candidates.map((c) => ({ ...c })) : [],
        tenpai: Array.isArray(r?.tenpai) ? [...r.tenpai] : undefined,
        hand_deal_in: r?.hand_deal_in ? { ...r.hand_deal_in } : undefined,
        hand_danger_points: r?.hand_danger_points ? { ...r.hand_danger_points } : undefined,
        miai_defense: r?.miai_defense
          ? Object.fromEntries(
              Object.entries(r.miai_defense).map(([k, rows]) => [k, rows.map((row) => [...row])]),
            )
          : undefined,
        value_pt: r?.value_pt,
        temperature: r?.temperature,
        error: item.error,
      };
    });
    return {
      evaluatedAt: Date.now(),
      focusModelIdx: Math.max(0, Math.min(evals.length - 1, this.aiFocusModelIdx)),
      evals,
      synth: this.aiSynth ? structuredClone(this.aiSynth) : null,
    };
  }

  private restoreSavedAiState(aiState?: ScenarioSavedAiState | null, openResultTab = false): boolean {
    if (!aiState || !Array.isArray(aiState.evals) || aiState.evals.length === 0) {
      this.clearAiResults();
      return false;
    }
    const installed = this.cb.getModels();
    const s = this.snapshot;
    const heroSt = s.seats[s.heroSeat];
    const riversSummary = s.seats.map((st) =>
      st.river.map((rv) => ({
        tile: rv.tile,
        called: Boolean(rv.calledByMeldId),
        tsumogiri: rv.tsumogiri,
      })),
    );
    const meldsSummary = s.seats.map((st) =>
      st.melds.map((ml) => ({
        type: ml.type,
        tiles: [...ml.tiles],
        called: ml.called || '',
        consumed: [...ml.consumed],
        ...(ml.addedTile ? { added: ml.addedTile } : {}),
      })),
    );
    const restored: ScenarioAiEvalItem[] = aiState.evals.map((ev) => {
      const matchedModel: StoredModelMeta =
        installed.find(
          (m) =>
            m.id === ev.modelId ||
            (m.mode === s.mode &&
              m.engine === ev.engine &&
              m.version.toLowerCase() === ev.modelVersion.toLowerCase()),
        ) ?? {
          id: ev.modelId || ev.modelVersion,
          label: ev.label || ev.modelVersion,
          version: ev.modelVersion,
          engine: ev.engine,
          mode: s.mode,
          fileName: '',
          sizeBytes: 0,
          sha256: '',
          uploadedAt: aiState.evaluatedAt || Date.now(),
          bots: ev.bot ? [ev.bot] : undefined,
        };
      const target: ScenarioAiTarget = {
        key: ev.modelKey || (ev.bot ? `${matchedModel.id}:${ev.bot}` : matchedModel.id),
        model: matchedModel,
        bot: ev.bot,
        modelVersion: ev.modelVersion,
        label: ev.label || ev.modelVersion,
        shortLabel: ev.shortLabel || ev.modelVersion,
        engine: ev.engine,
      };
      if (!ev.ok) {
        return { target, response: null, error: ev.error || 'AI 분석 실패' };
      }
      return {
        target,
        response: {
          ok: true,
          model_version: ev.modelVersion,
          metric_type: ev.engine === 'prism' ? 'ev' : 'prob',
          elapsed_ms: ev.elapsed_ms || 0,
          best: ev.best || ev.candidates[0]?.action || '',
          swapped_hand: [...(heroSt?.hand ?? [])],
          drawn: s.turn.drawnTile,
          dora: [...s.doraIndicators],
          scores: s.seats.map((st) => st.score),
          honba: s.honba,
          kyotaku: s.kyotaku,
          rivers: riversSummary,
          melds: meldsSummary,
          before: {},
          after: {},
          candidates: ev.candidates.map((c) => ({ ...c })),
          tenpai: ev.tenpai ? [...ev.tenpai] : undefined,
          hand_deal_in: ev.hand_deal_in ? { ...ev.hand_deal_in } : undefined,
          hand_danger_points: ev.hand_danger_points ? { ...ev.hand_danger_points } : undefined,
          miai_defense: ev.miai_defense
            ? Object.fromEntries(
                Object.entries(ev.miai_defense).map(([k, rows]) => [k, rows.map((row) => [...row])]),
              )
            : undefined,
          value_pt: ev.value_pt,
          temperature: ev.temperature,
        },
      };
    });
    this.aiResults = restored;
    this.aiSynth = aiState.synth ? structuredClone(aiState.synth) : null;
    this.aiFocusModelIdx = Math.max(0, Math.min(restored.length - 1, aiState.focusModelIdx ?? 0));
    const hasOk = restored.some((r) => Boolean(r.response?.ok));
    if (openResultTab && hasOk) {
      this.dockTab = 'result';
      if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
    }
    return hasOk;
  }

  private ensureAiSynth(): ScenarioSynthesizeResult | null {
    if (this.aiSynth && this.aiSynth.events?.length > 0) return this.aiSynth;
    try {
      const syn = synthesizeScenarioEvents(this.snapshot, {
        sourceEvents: this.sourceEvents ?? undefined,
      });
      this.aiSynth = syn;
      return syn;
    } catch {
      return null;
    }
  }

  private recordCurrentScenario(
    reason: ScenarioHistoryReason = 'auto',
    customTitle?: string,
  ): ScenarioHistoryRecord | null {
    if (!hasAnyScenarioContent(this.snapshot)) return null;
    const rec = recordScenarioHistory(this.snapshot, reason, customTitle, {
      aiState: this.buildCurrentAiState(),
      sessionHistoryId: this.activeSessionHistoryId,
    });
    if (rec) this.activeSessionHistoryId = rec.id;
    return rec;
  }

  private scheduleHistoryAutoSave(): void {
    if (this.historyAutoSaveTimer !== null) window.clearTimeout(this.historyAutoSaveTimer);
    this.historyAutoSaveTimer = window.setTimeout(() => {
      this.historyAutoSaveTimer = null;
      if (hasAnyScenarioContent(this.snapshot)) {
        this.recordCurrentScenario('auto');
      }
    }, 1800);
  }

  private persistDraftNow(force = false): void {
    if (!force && !hasAnyScenarioContent(this.snapshot)) {
      clearScenarioDraft();
      return;
    }
    saveScenarioDraft({
      snapshot: this.snapshot,
      editMode: this.editMode,
      revealOppHands: this.revealOppHands,
      savedAt: Date.now(),
      aiState: this.buildCurrentAiState(),
      activeHistoryId: this.activeSessionHistoryId,
    });
  }

  private scheduleDraftSave(): void {
    if (this.draftSaveTimer !== null) window.clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = window.setTimeout(() => {
      this.draftSaveTimer = null;
      this.persistDraftNow();
    }, 350);
    this.scheduleHistoryAutoSave();
  }

  private openStoredScenario(
    item: {
      id?: string;
      title: string;
      snapshot: ScenarioSnapshot;
      aiState?: ScenarioSavedAiState | null;
    },
    opts: { fromHistory: boolean; openResultTab: boolean; closeModal?: boolean; enterEditor?: boolean },
  ): void {
    if (hasAnyScenarioContent(this.snapshot)) {
      this.recordCurrentScenario('auto');
    }
    this.clearPhotoRef();
    this.sourceEvents = null;
    this.snapshot = structuredClone(item.snapshot);
    this.editMode = 'free';
    this.pendingChiRiver = null;
    this.centerPopover = null;
    this.activeSessionHistoryId = opts.fromHistory && item.id ? item.id : null;
    this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    this.dockTab = 'position';
    if (opts.closeModal) this.presetsModalOpen = false;
    const restoredAi = this.restoreSavedAiState(item.aiState, opts.openResultTab);
    this.resetHistory(opts.fromHistory ? `제작 기록 · ${item.title}` : `저장 국면 · ${item.title}`);
    this.syncDefaultTargets();
    this.persistDraftNow();
    this.cb.showToast(
      restoredAi ? `${item.title} 국면과 AI 복기 결과를 불러왔어요.` : `${item.title} 국면을 불러왔어요.`,
    );
    if (opts.enterEditor) {
      this.enterEditorView();
    } else {
      this.render();
    }
  }

  private resumeFromDraft(draft: ScenarioDraft): void {
    this.snapshot = structuredClone(draft.snapshot);
    this.editMode = draft.editMode;
    this.revealOppHands = draft.revealOppHands;
    this.activeSessionHistoryId = draft.activeHistoryId ?? null;
    this.resumeDraftBanner = null;
    this.centerPopover = null;
    this.presetsModalOpen = false;
    this.recordHistory('임시저장 이어서 하기');
    this.cursor =
      this.editMode === 'playthrough'
        ? { kind: 'river_add', seat: derivePlaythroughState(this.snapshot).activeSeat }
        : { kind: 'hand', slotIdx: null, target: 'hand' };
    this.dockTab = 'position';
    const restoredAi = this.restoreSavedAiState(draft.aiState, true);
    this.syncDefaultTargets();
    this.cb.showToast(
      restoredAi ? '임시저장된 국면과 AI 복기 결과를 이어서 열었어요.' : '임시저장된 국면을 불러와 이어서 편집해요.',
    );
    this.render();
  }

  loadFromEvents(req: {
    mode: GameMode;
    roundType?: 1 | 2 | 3;
    events: MjaiEvent[];
    stepIdx?: number;
    heroSeat?: number;
    seatNames?: string[];
    sourceLabel?: string;
  }): void {
    if (hasAnyScenarioContent(this.snapshot)) {
      this.recordCurrentScenario('auto');
    }
    const next = importScenarioFromEvents(req.events, req);
    const limit = req.stepIdx != null ? Math.max(1, Math.min(req.events.length, req.stepIdx)) : req.events.length;
    this.sourceEvents = req.events.slice(0, limit).map((e) => structuredClone(e));
    this.snapshot = next;
    this.activeSessionHistoryId = null;
    if (this.viewMode !== 'editor') {
      this.viewMode = 'editor';
      this.shellMounted = false;
      this.resetPrevSigs();
    }
    this.clearPhotoRef();
    this.recordHistory(req.sourceLabel ? `불러오기 · ${req.sourceLabel}` : '패보 국면 불러오기');
    this.editMode = 'free';
    this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    this.dockTab = 'position';
    this.pendingChiRiver = null;
    this.clearAiResults();
    this.syncDefaultTargets();
    this.recordCurrentScenario('import', req.sourceLabel);
    this.persistDraftNow();
    if (this.container) this.render();
  }

  private enterEditorView(): void {
    if (this.viewMode !== 'editor') {
      this.viewMode = 'editor';
      this.shellMounted = false;
      this.resetPrevSigs();
    }
    this.render();
  }

  private enterLobbyView(): void {
    if (hasAnyScenarioContent(this.snapshot)) {
      this.persistDraftNow();
      this.recordCurrentScenario('auto');
    }
    this.centerPopover = null;
    this.historyMenuOpen = false;
    this.photoRefHandle?.destroy();
    this.photoRefHandle = null;
    this.disconnectBoardScaler();
    this.shellMounted = false;
    this.resetPrevSigs();
    this.viewMode = 'lobby';
    this.render();
  }

  private clearPhotoRef(): void {
    const prevUrl = this.photoRef?.imageUrl;
    this.photoRef = null;
    this.photoRefHandle?.destroy();
    this.photoRefHandle = null;
    if (prevUrl && prevUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        // ignore
      }
    }
  }

  private openPhotoImport(initialPhotoFile?: File): void {
    openPhotoImportModal({
      initialMode: this.snapshot.mode,
      initialRoundType: this.snapshot.roundType,
      initialPhotoFile,
      onApply: (payload: PhotoImportApplyPayload) => {
        if (hasAnyScenarioContent(this.snapshot)) {
          this.recordCurrentScenario('auto');
        }
        this.clearPhotoRef();
        this.sourceEvents = null;
        this.activeSessionHistoryId = null;
        this.snapshot = structuredClone(payload.result.snapshot);
        this.photoRef = payload.refContext;
        this.editMode = 'free';
        this.viewMode = 'editor';
        this.shellMounted = false;
        this.resetPrevSigs();
        this.centerPopover = null;
        this.pendingChiRiver = null;
        this.cursor =
          this.snapshot.doraIndicators.length === 0
            ? { kind: 'dora' }
            : { kind: 'hand', slotIdx: null, target: 'hand' };
        this.dockTab = 'position';
        this.recordHistory(
          payload.refContext.mode === 'flat' ? '사진 인식 · 평면 나니키루' : '사진 인식 · 입체 국면',
        );
        this.clearAiResults();
        this.syncDefaultTargets();
        this.recordCurrentScenario('photo', payload.result.snapshot.sourceLabel);
        this.persistDraftNow();
        const lowN = payload.result.lowConfSlots.length;
        const oppUnkN = payload.result.lowConfSlots.filter((x) => x.area === 'river' && x.isUnknown).length;
        this.cb.showToast(
          lowN > 0
            ? oppUnkN === lowN
              ? `사진 인식을 적용했어요. 타가 버림패의 ? ${oppUnkN}장은 그대로 두고 바로 AI 복기를 돌릴 수 있어요.`
              : `사진 인식을 적용했어요. ? 표시된 패 ${lowN}장을 원본 사진과 비교해 확인해 보세요.`
            : '사진 인식을 국면에 적용했어요.',
        );
        this.render();
      },
    });
  }

  private renderAiSummaryBadgesHtml(
    aiSummary?: ScenarioAiSummary | null,
    rawBytes?: number,
    compBytes?: number,
  ): string {
    const parts: string[] = [];
    if (aiSummary && aiSummary.modelCount > 0) {
      const bestTxt = aiSummary.bestAction ? fmtActionKo(aiSummary.bestAction) : '';
      const pctTxt = aiSummary.bestProb != null ? ` ${Math.round(aiSummary.bestProb * 100)}%` : '';
      const modelTxt =
        aiSummary.models.length > 1
          ? `${aiSummary.models[0]} 외 ${aiSummary.models.length - 1}`
          : aiSummary.models[0] || '';
      const label = [bestTxt ? `추천 ${bestTxt}${pctTxt}` : 'AI 복기 완료', modelTxt].filter(Boolean).join(' · ');
      parts.push(`<span class="pr-ed-ai-saved-badge">${esc(label)}</span>`);
    }
    if (compBytes && compBytes > 0) {
      const kb = compBytes >= 1024 ? `${(compBytes / 1024).toFixed(1)} KB` : `${compBytes} B`;
      const ratio = rawBytes && rawBytes > 0 ? Math.max(0, Math.round((1 - compBytes / rawBytes) * 100)) : 0;
      const tip = rawBytes ? `원본 ${rawBytes.toLocaleString()}B → 압축 ${compBytes.toLocaleString()}B · ${ratio}% 절감` : `${kb} 압축 저장`;
      parts.push(`<span class="pr-ed-size-badge" title="${esc(tip)}">${kb}</span>`);
    }
    return parts.join('');
  }

  private renderLobbyView(): void {
    if (!this.container) return;
    const draft = loadScenarioDraft();
    const hasDraft = Boolean(draft && hasAnyScenarioContent(draft.snapshot));
    const historyList = listScenarioHistory();
    const savedList = listSavedScenarios();
    const reasonLabels: Record<string, string> = {
      ai: 'AI 복기',
      play: '이어 치기',
      photo: '사진 인식',
      import: '가져오기',
      export: '내보내기',
      auto: '자동 기록',
    };

    const listHtml =
      this.lobbyTab === 'history'
        ? historyList.length
          ? historyList
              .slice(0, 20)
              .map(
                (hRec) => `
              <div class="pr-ed-lobby-item${hRec.aiSummary ? ' has-ai' : ''}">
                <div class="pr-ed-lobby-item-main">
                  <div class="pr-ed-lobby-item-top">
                    <span class="pr-ed-hist-reason${hRec.reason === 'ai' ? ' is-ai' : ''}">${esc(reasonLabels[hRec.reason] || '기록')}</span>
                    <span class="pr-pill is-${hRec.mode}">${hRec.mode.toUpperCase()}</span>
                    <strong>${esc(hRec.title)}</strong>
                    ${this.renderAiSummaryBadgesHtml(hRec.aiSummary, hRec.rawBytes, hRec.compressedBytes)}
                  </div>
                  <div class="pr-ed-lobby-item-sub">${esc(hRec.summary)} · ${formatScenarioDateTime(hRec.savedAt)}</div>
                </div>
                <div class="pr-ed-preset-acts">
                  ${
                    hRec.aiSummary
                      ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-lobby-hist-review="${esc(hRec.id)}">복기 보기</button>
                         <button type="button" class="pr-btn pr-btn-sm" data-lobby-hist-load="${esc(hRec.id)}">편집</button>`
                      : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-lobby-hist-load="${esc(hRec.id)}">열기</button>`
                  }
                  <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-lobby-hist-del="${esc(hRec.id)}" aria-label="삭제">삭제</button>
                </div>
              </div>`,
              )
              .join('')
          : `<div class="pr-ed-lobby-empty">아직 제작 기록이 없어요. 위에서 사진을 올리거나 빈 국면으로 시작해 보세요.</div>`
        : savedList.length
          ? savedList
              .map(
                (p) => `
              <div class="pr-ed-lobby-item${p.aiSummary ? ' has-ai' : ''}">
                <div class="pr-ed-lobby-item-main">
                  <div class="pr-ed-lobby-item-top">
                    <span class="pr-pill is-${p.mode}">${p.mode.toUpperCase()}</span>
                    <strong>${esc(p.title)}</strong>
                    ${this.renderAiSummaryBadgesHtml(p.aiSummary, p.rawBytes, p.compressedBytes)}
                  </div>
                  <div class="pr-ed-lobby-item-sub">${p.summary ? `${esc(p.summary)} · ` : ''}${formatScenarioDateTime(p.savedAt)}</div>
                </div>
                <div class="pr-ed-preset-acts">
                  ${
                    p.aiSummary
                      ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-lobby-saved-review="${esc(p.id)}">복기 보기</button>
                         <button type="button" class="pr-btn pr-btn-sm" data-lobby-saved-load="${esc(p.id)}">편집</button>`
                      : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-lobby-saved-load="${esc(p.id)}">열기</button>`
                  }
                  <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-lobby-saved-del="${esc(p.id)}" aria-label="삭제">삭제</button>
                </div>
              </div>`,
              )
              .join('')
          : `<div class="pr-ed-lobby-empty">저장된 국면이 아직 없어요.</div>`;

    this.container.innerHTML = `
      <div class="pr-ed-lobby-wrap">
        <div class="pr-ed-lobby-head">
          <div>
            <h2 class="pr-ed-lobby-title">국면 제작</h2>
            <p class="pr-ed-lobby-sub">오프라인 마작 사진 자동 인식 또는 직접 입력으로 원하는 국면을 만들고 즉시 AI 분석 · 이어 치기를 실행하세요.</p>
          </div>
        </div>

        ${
          hasDraft && draft
            ? `<div class="pr-ed-lobby-resume">
                <div class="pr-ed-lobby-resume-info">
                  <span class="pr-pill is-accent">임시저장</span>
                  <div>
                    <strong>${esc(defaultScenarioTitle(draft.snapshot))}</strong>
                    <span class="pr-ed-lobby-resume-meta">${draft.snapshot.mode.toUpperCase()} · ${formatScenarioDateTime(draft.savedAt)}</span>
                  </div>
                </div>
                <div class="pr-ed-lobby-resume-acts">
                  <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-lobby-resume-btn">이어서 편집 →</button>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-lobby-discard-draft" title="임시저장 비우기">비우기</button>
                </div>
              </div>`
            : ''
        }

        <div class="pr-ed-lobby-grid">
          <div class="pr-ed-lobby-card is-blank">
            <div class="pr-ed-lobby-card-top">
              <div class="pr-ed-lobby-ico is-blank">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9"></path>
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                </svg>
              </div>
              <span class="pr-pill">자유편집 · 순서대로 입력</span>
            </div>
            <h3>빈 국면에서 직접 제작</h3>
            <p>빈 국면에서 손패, 도라표시패, 버림패, 후로, 점수를 직접 배치합니다.</p>
            <div class="pr-ed-lobby-card-acts">
              <button type="button" class="pr-btn pr-btn-sm pr-ed-lobby-mode-btn is-4p" id="pr-lobby-new-4p">4인 마작 시작</button>
              <button type="button" class="pr-btn pr-btn-sm pr-ed-lobby-mode-btn is-3p" id="pr-lobby-new-3p">3인 마작 시작</button>
            </div>
          </div>

          <div class="pr-ed-lobby-card is-photo" id="pr-lobby-photo-card" tabindex="0" role="button">
            <div class="pr-ed-lobby-card-top">
              <div class="pr-ed-lobby-ico is-photo">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                  <circle cx="12" cy="13" r="4"></circle>
                </svg>
              </div>
              <span class="pr-pill is-accent">기기 내 로컬 AI</span>
            </div>
            <h3>오프라인 대국 사진으로 국면 만들기</h3>
            <p>오프라인 대국 사진에서 손패, 버림패, 후로패, 도라표시패 등을 자동 인식합니다. 입체 나니키루와 평면 나니키루를 모두 지원합니다.</p>
            <div class="pr-ed-lobby-card-acts">
              <button type="button" class="pr-btn pr-btn-sm pr-btn-primary pr-ed-ico-btn" id="pr-lobby-open-photo">${ICO.camera}<span>사진 올리기 · 촬영</span></button>
              <span class="pr-ed-lobby-drop-hint">사진 드래그 & 드롭 가능</span>
            </div>
          </div>
        </div>

        <div class="pr-ed-lobby-tools">
          <button type="button" class="pr-btn pr-btn-sm" id="pr-lobby-import-json">${ICO.upload}<span>천봉 JSON / MJAI 가져오기</span></button>
        </div>

        <section class="pr-card pr-ed-lobby-list-card">
          <div class="pr-ed-lobby-tabs" role="tablist">
            <button type="button" class="pr-ed-mtab${this.lobbyTab === 'history' ? ' is-on' : ''}" data-lobby-tab="history" role="tab" aria-selected="${this.lobbyTab === 'history'}">최근 제작 기록 (${historyList.length})</button>
            <button type="button" class="pr-ed-mtab${this.lobbyTab === 'saved' ? ' is-on' : ''}" data-lobby-tab="saved" role="tab" aria-selected="${this.lobbyTab === 'saved'}">내 저장 국면 (${savedList.length})</button>
          </div>
          <div class="pr-ed-lobby-list">${listHtml}</div>
        </section>
      </div>
      <div id="pr-ed-modals-slot">${this.renderModalsHtml()}</div>
    `;

    const root = this.container;
    const photoCard = root.querySelector<HTMLElement>('#pr-lobby-photo-card');
    photoCard?.addEventListener('click', () => this.openPhotoImport());
    photoCard?.addEventListener('dragover', (e) => {
      e.preventDefault();
      photoCard.classList.add('is-dragover');
    });
    photoCard?.addEventListener('dragleave', () => photoCard.classList.remove('is-dragover'));
    photoCard?.addEventListener('drop', (e) => {
      e.preventDefault();
      photoCard.classList.remove('is-dragover');
      const f = e.dataTransfer?.files?.[0];
      if (f) this.openPhotoImport(f);
    });
    root.querySelector('#pr-lobby-open-photo')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openPhotoImport();
    });

    root.querySelector('#pr-lobby-resume-btn')?.addEventListener('click', () => {
      if (draft) {
        this.viewMode = 'editor';
        this.shellMounted = false;
        this.resetPrevSigs();
        this.resumeFromDraft(draft);
      }
    });
    root.querySelector('#pr-lobby-discard-draft')?.addEventListener('click', () => {
      clearScenarioDraft();
      this.snapshot = createBlankScenario('4p');
      this.resetHistory('빈 국면');
      this.renderLobbyView();
    });

    const startBlank = (mode: GameMode) => {
      if (hasAnyScenarioContent(this.snapshot)) {
        this.recordCurrentScenario('auto');
      }
      this.clearPhotoRef();
      this.sourceEvents = null;
      this.activeSessionHistoryId = null;
      this.snapshot = createBlankScenario(mode);
      this.editMode = 'free';
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      this.dockTab = 'position';
      this.pendingChiRiver = null;
      this.resetHistory(`${mode === '3p' ? '3인' : '4인'} 빈 국면`);
      this.clearAiResults();
      this.syncDefaultTargets();
      this.enterEditorView();
    };
    root.querySelector('#pr-lobby-new-4p')?.addEventListener('click', () => startBlank('4p'));
    root.querySelector('#pr-lobby-new-3p')?.addEventListener('click', () => startBlank('3p'));

    root.querySelector('#pr-lobby-import-json')?.addEventListener('click', () => {
      this.importModalOpen = true;
      this.renderLobbyView();
    });

    root.querySelectorAll<HTMLButtonElement>('[data-lobby-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        this.lobbyTab = b.dataset.lobbyTab === 'saved' ? 'saved' : 'history';
        this.renderLobbyView();
      }),
    );

    root.querySelectorAll<HTMLButtonElement>('[data-lobby-hist-review]').forEach((b) =>
      b.addEventListener('click', () => {
        const rec = historyList.find((x) => x.id === b.dataset.lobbyHistReview);
        if (!rec) return;
        this.openStoredScenario(rec, { fromHistory: true, openResultTab: true, enterEditor: true });
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('[data-lobby-hist-load]').forEach((b) =>
      b.addEventListener('click', () => {
        const rec = historyList.find((x) => x.id === b.dataset.lobbyHistLoad);
        if (!rec) return;
        this.openStoredScenario(rec, { fromHistory: true, openResultTab: false, enterEditor: true });
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('[data-lobby-hist-del]').forEach((b) =>
      b.addEventListener('click', () => {
        deleteScenarioHistory(b.dataset.lobbyHistDel!);
        this.renderLobbyView();
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('[data-lobby-saved-review]').forEach((b) =>
      b.addEventListener('click', () => {
        const p = savedList.find((x) => x.id === b.dataset.lobbySavedReview);
        if (!p) return;
        this.openStoredScenario(p, { fromHistory: false, openResultTab: true, enterEditor: true });
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('[data-lobby-saved-load]').forEach((b) =>
      b.addEventListener('click', () => {
        const p = savedList.find((x) => x.id === b.dataset.lobbySavedLoad);
        if (!p) return;
        this.openStoredScenario(p, { fromHistory: false, openResultTab: false, enterEditor: true });
      }),
    );
    root.querySelectorAll<HTMLButtonElement>('[data-lobby-saved-del]').forEach((b) =>
      b.addEventListener('click', () => {
        deleteScenarioPreset(b.dataset.lobbySavedDel!);
        this.renderLobbyView();
      }),
    );

    const modalsSlot = root.querySelector<HTMLElement>('#pr-ed-modals-slot');
    if (modalsSlot) this.bindModalEvents(modalsSlot);
    translateDomTree(this.container, getSavedLang());
  }

  private resetPrevSigs(): void {
    for (const k of Object.keys(this.prevSigs) as Array<keyof typeof this.prevSigs>) {
      this.prevSigs[k] = '';
    }
  }

  private resetHistory(label: string): void {
    this.history = [{ snapshot: structuredClone(this.snapshot), label, at: Date.now() }];
    this.historyIdx = 0;
  }

  private recordHistory(label: string): void {
    if (this.historyIdx < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIdx + 1);
    }
    this.history.push({ snapshot: structuredClone(this.snapshot), label, at: Date.now() });
    if (this.history.length > 60) this.history.shift();
    this.historyIdx = this.history.length - 1;
  }

  private canUndo(): boolean {
    return this.historyIdx > 0;
  }

  private canRedo(): boolean {
    return this.historyIdx < this.history.length - 1;
  }

  private undo(): void {
    if (!this.canUndo()) return;
    const undoneLabel = this.history[this.historyIdx]?.label || '';
    this.historyIdx -= 1;
    this.snapshot = structuredClone(this.history[this.historyIdx].snapshot);
    this.sanitizeCursor();
    this.clearAiResults();
    this.syncDefaultTargets();
    this.historyMenuOpen = false;
    this.cb.showToast(
      `뒤로가기 · ${this.history[this.historyIdx].label}${undoneLabel ? ` (취소: ${undoneLabel})` : ''}`,
    );
    this.render();
  }

  private redo(): void {
    if (!this.canRedo()) return;
    this.historyIdx += 1;
    this.snapshot = structuredClone(this.history[this.historyIdx].snapshot);
    this.sanitizeCursor();
    this.clearAiResults();
    this.syncDefaultTargets();
    this.historyMenuOpen = false;
    this.cb.showToast(`앞으로가기 · ${this.history[this.historyIdx].label}`);
    this.render();
  }

  private jumpToHistory(idx: number): void {
    if (idx < 0 || idx >= this.history.length || idx === this.historyIdx) {
      this.historyMenuOpen = false;
      this.render();
      return;
    }
    this.historyIdx = idx;
    this.snapshot = structuredClone(this.history[idx].snapshot);
    this.sanitizeCursor();
    this.clearAiResults();
    this.syncDefaultTargets();
    this.historyMenuOpen = false;
    this.cb.showToast(`히스토리 #${idx} · ${this.history[idx].label}`);
    this.render();
  }

  private sanitizeCursor(): void {
    const pnum = pnumForMode(this.snapshot.mode);
    const c = this.cursor;
    if (c.kind === 'river_tile') {
      const st = this.snapshot.seats[c.seat];
      if (!st || !st.river.some((r) => r.id === c.tileId)) {
        this.cursor = { kind: 'river_add', seat: Math.min(c.seat, pnum - 1) };
      }
    } else if (c.kind === 'meld_edit') {
      const st = this.snapshot.seats[c.seat];
      if (!st || !st.melds.some((m) => m.id === c.meldId)) {
        this.cursor = { kind: 'meld_add', seat: Math.min(c.seat, pnum - 1) };
      }
    } else if (c.kind === 'kita' && this.snapshot.mode !== '3p') {
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    } else if ('seat' in c && c.seat >= pnum) {
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    }
  }

  private mutate(fn: (snap: ScenarioSnapshot) => void, label: string, rerender = true): void {
    this.modeSwitchPristine = false;
    this.resumeDraftBanner = null;
    fn(this.snapshot);
    autoSyncHeroTurnKind(this.snapshot);
    this.recordHistory(label);
    this.scheduleDraftSave();
    this.clearAiResults();
    if (rerender) this.render();
  }

  private attachKeyHandler(): void {
    this.detachKeyHandler();
    this.keyHandler = (ev: KeyboardEvent) => {
      if (!this.container) return;
      if (ev.key === 'Escape') {
        if (this.centerPopover || this.historyMenuOpen || this.presetsModalOpen || this.importModalOpen) {
          ev.preventDefault();
          this.centerPopover = null;
          this.historyMenuOpen = false;
          this.presetsModalOpen = false;
          this.importModalOpen = false;
          this.render();
        } else if (this.keypadFocusTile) {
          ev.preventDefault();
          this.keypadFocusTile = null;
          this.syncKeypadFocusVisual();
        }
        return;
      }
      const targetEl = ev.target as HTMLElement | null;
      const tag = targetEl?.tagName || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || targetEl?.isContentEditable) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        if (ev.shiftKey) this.redo();
        else this.undo();
      } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') {
        ev.preventDefault();
        this.redo();
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (this.deleteFocusedItem()) ev.preventDefault();
      } else if (
        this.viewMode === 'editor' &&
        this.dockTab === 'position' &&
        !this.centerPopover &&
        !this.historyMenuOpen &&
        !this.presetsModalOpen &&
        !this.importModalOpen
      ) {
        const cycleKey = parseTileCycleKey(ev);
        if (cycleKey) {
          const kpHost = this.container.querySelector<HTMLElement>('#pr-ed-kp-host');
          if (kpHost) {
            const availSet = new Set<string>();
            kpHost.querySelectorAll<HTMLButtonElement>('[data-ed-kp-tile]').forEach((b) => {
              if (!b.disabled && b.dataset.edKpTile) availSet.add(b.dataset.edKpTile);
            });
            const cands = getTileCycleCandidates(cycleKey, {
              is3p: this.snapshot.mode === '3p',
              akaEnabled: this.snapshot.akaEnabled,
            });
            const nextTile = nextCycleTile(this.keypadFocusTile, cands, (tc) => availSet.has(tc));
            if (nextTile) {
              ev.preventDefault();
              this.keypadFocusTile = nextTile;
              this.syncKeypadFocusVisual();
            }
          }
          return;
        }
        if ((ev.key === ' ' || ev.code === 'Space' || ev.key === 'Enter') && this.keypadFocusTile) {
          const kpHost = this.container.querySelector<HTMLElement>('#pr-ed-kp-host');
          const focusBtn = kpHost?.querySelector<HTMLButtonElement>(
            `[data-ed-kp-tile="${this.keypadFocusTile}"]`,
          );
          if (focusBtn && !focusBtn.disabled) {
            ev.preventDefault();
            this.handleKeypadTileClick(this.keypadFocusTile);
            return;
          }
        }
        if (ev.key === 'Enter') {
          const val = validateScenario(this.snapshot);
          if (val.ok && !this.aiRunning && this.selectedTargetKeys.size > 0) {
            ev.preventDefault();
            void this.runAiEvaluation();
          }
        }
      } else if (ev.key === 'Enter' && !this.presetsModalOpen && !this.importModalOpen) {
        const val = validateScenario(this.snapshot);
        if (val.ok && !this.aiRunning && this.selectedTargetKeys.size > 0) {
          ev.preventDefault();
          void this.runAiEvaluation();
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  private detachKeyHandler(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  private disconnectBoardScaler(): void {
    if (this.resizeObs) {
      this.resizeObs.disconnect();
      this.resizeObs = null;
    }
    if (this.resizeHandler) {
      window.removeEventListener('resize', this.resizeHandler);
      window.removeEventListener('orientationchange', this.resizeHandler);
      this.resizeHandler = null;
    }
  }

  private updateBoardScale(): void {
    const outer = this.container?.querySelector<HTMLElement>('#pr-ed-board-outer');
    const board = outer?.querySelector<HTMLElement>('.rv-board');
    const selfBar = this.container?.querySelector<HTMLElement>('#pr-ed-self-bar');
    if (outer && board) {
      const w = outer.clientWidth;
      const h = outer.clientHeight;
      if (w > 0 && h > 0) {
        const scale = Math.min(w / 700, h / 610, 1.32);
        this.lastRvScale = scale.toFixed(4);
        board.style.setProperty('--rv-scale', this.lastRvScale);
      }
    }
    if (selfBar) {
      const sw = selfBar.clientWidth;
      if (sw > 0) {
        const hero = this.snapshot.seats[this.snapshot.heroSeat];
        const needBase = expectedConcealedCount(hero?.melds.length || 0);
        const handSlots = Math.max(
          hero?.hand.length || 0,
          this.snapshot.turn.kind === 'self_after_call' ? needBase + 1 : needBase,
        );
        const drawnUnit = this.snapshot.turn.kind === 'self_tsumo' ? 1.25 : 0;
        const meldsUnits = (hero?.melds || []).reduce((acc, m) => acc + meldTileUnits(m) * 0.78 + 0.35, 0);
        const hasMeldsGap = (hero?.melds.length || 0) > 0 ? 0.55 : 0;
        const totalUnits = Math.max(12, handSlots + drawnUnit + meldsUnits + hasMeldsGap);
        const hdW = Math.max(18, Math.min(38, Math.floor((sw - 22) / (totalUnits * 1.08))));
        const mlW = Math.max(15, Math.min(28, Math.round(hdW * 0.74)));
        selfBar.style.setProperty('--hd-w', `${hdW}px`);
        selfBar.style.setProperty('--ml-w', `${mlW}px`);
      }
    }
    // Live-switch between Desktop 10-col keypad and Mobile Miai 6-col portrait pad when viewport crosses 899px
    const wantMob = typeof window !== 'undefined' && window.innerWidth <= 899 ? 'm' : 'd';
    if (this.prevSigs.keypadKey && !this.prevSigs.keypadKey.endsWith(`|${wantMob}`)) {
      this.syncPersistentKeypad(validateScenario(this.snapshot));
    }
  }

  private attachBoardScalerOnce(): void {
    this.disconnectBoardScaler();
    const outer = this.container?.querySelector<HTMLElement>('#pr-ed-board-outer');
    const selfBar = this.container?.querySelector<HTMLElement>('#pr-ed-self-bar');
    const update = () => this.updateBoardScale();
    update();
    if (typeof ResizeObserver !== 'undefined' && outer) {
      this.resizeObs = new ResizeObserver(update);
      this.resizeObs.observe(outer);
      if (selfBar) this.resizeObs.observe(selfBar);
    }
    this.resizeHandler = update;
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
  }

  private clearAiResults(): void {
    this.aiResults = [];
    this.aiSynth = null;
    this.aiFocusModelIdx = 0;
  }

  private availableTargets(): ScenarioAiTarget[] {
    return buildScenarioAiTargets(this.cb.getModels(), this.snapshot.mode);
  }

  private syncDefaultTargets(): void {
    const avail = this.availableTargets();
    const availKeys = new Set(avail.map((t) => t.key));
    for (const k of [...this.selectedTargetKeys]) {
      if (!availKeys.has(k)) this.selectedTargetKeys.delete(k);
    }
    if (this.selectedTargetKeys.size === 0 && avail.length > 0) {
      const miaiB = avail.find((t) => t.engine === 'miai' && t.bot === 'B');
      this.selectedTargetKeys.add((miaiB ?? avail[0]).key);
    }
  }

  private switchMode(nextMode: GameMode): void {
    if (nextMode === this.snapshot.mode) return;
    const prevMode = this.snapshot.mode;
    const canRestoreExact = this.modeSwitchPristine && Boolean(this.modeStash[nextMode]);
    let converted: ScenarioSnapshot;
    if (canRestoreExact && this.modeStash[nextMode]) {
      converted = structuredClone(this.modeStash[nextMode]!);
      this.modeStash[prevMode] = structuredClone(this.snapshot);
    } else {
      this.modeStash[prevMode] = structuredClone(this.snapshot);
      converted = convertScenarioMode(this.snapshot, nextMode, this.modeStash[nextMode] ?? null);
    }
    this.mutate(
      (s) => {
        Object.assign(s, converted);
      },
      canRestoreExact
        ? `${nextMode === '3p' ? '3인' : '4인'} 국면 원복`
        : `${nextMode === '3p' ? '3인' : '4인'} 모드 전환`,
      false,
    );
    this.modeSwitchPristine = true;
    this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    this.furoTapAction = null;
    this.pendingChiRiver = null;
    if (nextMode === '3p' && tileKind(this.furoBaseTile) < 0) this.furoBaseTile = '5p';
    this.syncDefaultTargets();
    this.cb.showToast(
      canRestoreExact
        ? `이전 ${nextMode === '3p' ? '3인' : '4인'} 국면을 그대로 복원했습니다.`
        : `${nextMode === '3p' ? '3인' : '4인'} 모드로 자동 보정 전환했습니다 (다시 누르면 원복).`,
    );
    this.render();
  }

  private seatShortTitle(seat: number): string {
    const pnum = pnumForMode(this.snapshot.mode);
    const rel = relativeSeatLabel(seat, this.snapshot.heroSeat, pnum);
    const wind = seatWindChar(seat, this.snapshot.oya, pnum);
    return `${rel}(${wind})`;
  }

  private currentHeroShorthand(): string {
    const hero = this.snapshot.seats[this.snapshot.heroSeat];
    if (!hero) return '';
    const base = formatShorthandTiles(hero.hand, true);
    if (this.snapshot.turn.kind === 'self_tsumo' && this.snapshot.turn.drawnTile) {
      return `${base}${formatShorthandTiles([this.snapshot.turn.drawnTile], true)}`;
    }
    return base;
  }

  private deleteFocusedItem(): boolean {
    if (this.editMode === 'playthrough' && this.cursor.kind !== 'hand') {
      const pt = derivePlaythroughState(this.snapshot);
      const last = pt.lastDiscard;
      if (!last) return false;
      this.mutate((sn) => {
        rewindPlaythroughToDiscard(sn, pt, last.seat, last.tileId);
      }, `실전 직전 타패 취소 (${last.tile})`);
      return true;
    }

    const c = this.cursor;
    if (c.kind === 'hand') {
      const hero = this.snapshot.seats[this.snapshot.heroSeat];
      if (c.slotIdx === -1 && this.snapshot.turn.drawnTile) {
        const prev = this.snapshot.turn.drawnTile;
        this.mutate((sn) => {
          sn.turn.drawnTile = null;
        }, `쯔모패 삭제 (${prev})`);
        return true;
      }
      if (c.slotIdx != null && c.slotIdx >= 0 && hero.hand[c.slotIdx]) {
        const prev = hero.hand[c.slotIdx];
        this.mutate((sn) => {
          sn.seats[sn.heroSeat].hand.splice(c.slotIdx!, 1);
        }, `내 손패 삭제 (${prev})`, false);
        this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
        this.render();
        return true;
      }
      if (c.slotIdx === null) {
        if (this.snapshot.turn.kind === 'self_tsumo' && this.snapshot.turn.drawnTile) {
          const prev = this.snapshot.turn.drawnTile;
          this.mutate((sn) => {
            sn.turn.drawnTile = null;
          }, `쯔모패 삭제 (${prev})`);
          return true;
        }
        if (hero.hand.length > 0) {
          const prev = hero.hand[hero.hand.length - 1];
          this.mutate((sn) => {
            sn.seats[sn.heroSeat].hand.pop();
          }, `내 손패 삭제 (${prev})`);
          return true;
        }
      }
      return false;
    }

    if (c.kind === 'river_tile') {
      const st = this.snapshot.seats[c.seat];
      const idx = st.river.findIndex((r) => r.id === c.tileId);
      if (idx < 0) return false;
      const tile = st.river[idx].tile;
      this.mutate(
        (sn) => {
          const removed = sn.seats[c.seat].river.splice(idx, 1)[0];
          if (removed?.calledByMeldId && removed.calledBySeat != null) {
            const caller = sn.seats[removed.calledBySeat];
            const mi = caller.melds.findIndex((m) => m.id === removed.calledByMeldId);
            if (mi >= 0) caller.melds.splice(mi, 1);
          }
          if (removed?.riichi) {
            if (sn.seats[c.seat].river.length > 0) {
              sn.seats[c.seat].river[sn.seats[c.seat].river.length - 1].riichi = true;
            } else {
              setSeatRiichiWithStick(sn, c.seat, false);
            }
          }
        },
        `${this.seatShortTitle(c.seat)} 버림패 삭제 (${tile})`,
        false,
      );
      const remRiver = this.snapshot.seats[c.seat].river;
      if (remRiver.length > 0) {
        const nextIdx = Math.min(idx, remRiver.length - 1);
        this.cursor = {
          kind: 'river_tile',
          seat: c.seat,
          tileId: remRiver[nextIdx].id,
          callerSeat: c.callerSeat,
        };
      } else {
        this.cursor = { kind: 'river_add', seat: c.seat };
      }
      this.render();
      return true;
    }

    if (c.kind === 'river_add') {
      const st = this.snapshot.seats[c.seat];
      if (!st.river.length) return false;
      const lastTile = st.river[st.river.length - 1].tile;
      this.mutate((sn) => {
        const rem = sn.seats[c.seat].river.pop();
        if (rem?.calledByMeldId && rem.calledBySeat != null) {
          const cm = sn.seats[rem.calledBySeat].melds;
          const mi = cm.findIndex((m) => m.id === rem.calledByMeldId);
          if (mi >= 0) cm.splice(mi, 1);
        }
        if (rem?.riichi) {
          if (sn.seats[c.seat].river.length > 0) {
            sn.seats[c.seat].river[sn.seats[c.seat].river.length - 1].riichi = true;
          } else {
            setSeatRiichiWithStick(sn, c.seat, false);
          }
        }
      }, `${this.seatShortTitle(c.seat)} 끝 버림패 삭제 (${lastTile})`);
      return true;
    }

    if (c.kind === 'meld_edit') {
      this.removeMeldById(c.seat, c.meldId);
      this.cursor = { kind: 'meld_add', seat: c.seat };
      this.render();
      return true;
    }

    return false;
  }

  private fillOpponentHandNow(seat: number): void {
    const st = this.snapshot.seats[seat];
    if (!st) return;
    const need = expectedConcealedCount(st.melds.length);
    const val = validateScenario(this.snapshot);
    // Synthesize a temporary clone with the current opponentHandMode so we reuse the exact smart/random pool builder!
    const tmp = structuredClone(this.snapshot);
    tmp.seats[seat].hand = [];
    tmp.seats[seat].handPinned = false;
    try {
      const syn = synthesizeScenarioEvents(tmp, { opponentHandMode: tmp.opponentHandMode });
      const built = syn.synthesizedHands[seat] ?? [];
      if (built.length > 0) {
        this.revealOppHands = true;
        this.mutate((sn) => {
          sn.seats[seat].hand = sortMjaiTiles(built.slice(0, need));
          sn.seats[seat].handPinned = true;
        }, `${this.seatShortTitle(seat)} 상대 손패 채워넣기`);
        return;
      }
    } catch {
      // Fallback if scenario currently has an unrelated validation issue: draw directly from remainingByTile!
    }
    const pool: string[] = [];
    for (const [tc, cnt] of Object.entries(val.remainingByTile)) {
      for (let i = 0; i < cnt; i++) pool.push(tc);
    }
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const needMore = Math.max(0, need - st.hand.length);
    const added = pool.slice(0, needMore);
    if (!added.length) {
      this.cb.showToast('채워넣을 남은 패가 부족합니다.');
      return;
    }
    this.revealOppHands = true;
    this.mutate((sn) => {
      sn.seats[seat].hand = sortMjaiTiles([...sn.seats[seat].hand, ...added].slice(0, need));
      sn.seats[seat].handPinned = true;
    }, `${this.seatShortTitle(seat)} 상대 손패 채워넣기`);
  }

  private renderCursorHeaderText(pt: PlaythroughState): string {
    const s = this.snapshot;
    const c = this.cursor;
    const hero = s.seats[s.heroSeat];
    const needBase = expectedConcealedCount(hero.melds.length);
    if (this.editMode === 'playthrough' && c.kind !== 'hand' && c.kind !== 'dora' && c.kind !== 'meld_add' && c.kind !== 'meld_edit') {
      const isHeroTurn = pt.activeSeat === s.heroSeat;
      return isHeroTurn
        ? `순서대로 입력 · 내 차례 (${this.seatShortTitle(pt.activeSeat)})`
        : `순서대로 입력 · ${this.seatShortTitle(pt.activeSeat)} 차례`;
    }
    if (c.kind === 'hand') {
      if (c.slotIdx === -1) return `내 쯔모패 (${s.turn.drawnTile ? formatTileCodeZ(s.turn.drawnTile) : '?'})`;
      if (c.slotIdx !== null) return `내 손패 #${c.slotIdx + 1} (${hero.hand[c.slotIdx] ? formatTileCodeZ(hero.hand[c.slotIdx]) : '?'})`;
      if (c.target === 'drawn') return '내 쯔모패 선택';
      return `내 손패 입력 (${hero.hand.length}/${needBase})`;
    }
    if (c.kind === 'river_add') return `${this.seatShortTitle(c.seat)} 버림패 추가 (${s.seats[c.seat].river.length}장)`;
    if (c.kind === 'river_tile') {
      const idx = s.seats[c.seat].river.findIndex((r) => r.id === c.tileId);
      const rt = idx >= 0 ? s.seats[c.seat].river[idx] : null;
      return `${this.seatShortTitle(c.seat)} 버림패 #${idx + 1}${rt ? ` (${formatTileCodeZ(rt.tile)})` : ''}`;
    }
    if (c.kind === 'meld_add') return `${this.seatShortTitle(c.seat)} 후로 추가`;
    if (c.kind === 'meld_edit') return `${this.seatShortTitle(c.seat)} 후로 편집`;
    if (c.kind === 'dora') return `도라표시패 (${s.doraIndicators.length}/5)`;
    if (c.kind === 'kita') return `3인 북빼기(北) 편집`;
    if (c.kind === 'opp_hand') return `${this.seatShortTitle(c.seat)} 상대 손패`;
    return '편집';
  }

  private renderPlaythroughContextHtml(
    val: ReturnType<typeof validateScenario>,
    pt: PlaythroughState,
  ): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const acts = getAvailablePlaythroughActions(s, pt, val);
    const actSeat = pt.activeSeat;
    const isHeroTurn = actSeat === s.heroSeat;
    const hero = s.seats[s.heroSeat];
    const needBase = expectedConcealedCount(hero.melds.length);
    const missingHand = Math.max(0, needBase - hero.hand.length);

    let statusHint = '';
    const lastOppDiscard = pt.lastDiscard && pt.lastDiscard.seat !== s.heroSeat ? pt.lastDiscard : null;
    if (isHeroTurn) {
      if (missingHand > 0) statusHint = `내 차례 · 손패 ${missingHand}장 더 채우면 AI 분석 가능`;
      else if (s.turn.kind === 'opp_discard' && lastOppDiscard) statusHint = `${this.seatShortTitle(lastOppDiscard.seat)} 타패(${formatTileCodeZ(lastOppDiscard.tile)}) 후로·론·스킵 분석 가능 · 또는 쯔모패 입력`;
      else if (s.turn.kind === 'self_tsumo' && !s.turn.drawnTile) statusHint = '내 차례 · 쯔모패 1장을 채우거나 손패를 눌러 타패';
      else statusHint = '내 차례 · 바로 AI 분석하거나 손패를 눌러 계속 진행';
    } else if (lastOppDiscard && s.turn.kind === 'opp_discard') {
      statusHint = `${this.seatShortTitle(lastOppDiscard.seat)} 타패(${formatTileCodeZ(lastOppDiscard.tile)}) 후로·론·스킵 AI 분석 가능 · 다음은 ${this.seatShortTitle(actSeat)} 차례`;
    } else {
      statusHint = `${this.seatShortTitle(actSeat)} 차례 · 키패드에서 버릴 패를 누르세요 (과거 버림패 더블클릭: 되감기)`;
    }

    const ponBtns = acts.ponSeats
      .map(
        (p) =>
          `<button type="button" class="pr-btn pr-btn-sm" data-ed-pt-call="pon" data-seat="${p.seat}" ${!p.enabled ? `disabled title="${esc(p.reason || '')}"` : ''}>${esc(relativeSeatLabel(p.seat, s.heroSeat, pnum))} 퐁</button>`,
      )
      .join('');
    const kanBtns = acts.kanSeats
      .map(
        (k) =>
          `<button type="button" class="pr-btn pr-btn-sm" data-ed-pt-call="daiminkan" data-seat="${k.seat}" ${!k.enabled ? `disabled title="${esc(k.reason || '')}"` : ''}>${esc(relativeSeatLabel(k.seat, s.heroSeat, pnum))} 깡</button>`,
      )
      .join('');

    return `
      <div class="pr-ed-ctx-box pr-ed-pt-box">
        <div class="pr-ed-pt-hint">${esc(statusHint)}</div>
        <div class="pr-ed-ctx-row">
          <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-pt-del" ${!pt.lastDiscard ? 'disabled' : ''}>직전 삭제</button>
          <div class="pr-ed-seg-mini" role="group" aria-label="테다시 쯔모기리 토글">
            <button type="button" class="pr-ed-seg-btn${!this.riverInputTsumogiri ? ' is-on' : ''}" data-ed-rv-tsumogiri="0">테다시</button>
            <button type="button" class="pr-ed-seg-btn${this.riverInputTsumogiri ? ' is-on' : ''}" data-ed-rv-tsumogiri="1">쯔모기리</button>
          </div>
          <button type="button" class="pr-ed-tog-pill${this.riverInputRiichi ? ' is-on' : ''}" id="pr-ed-rv-add-riichi-tog" ${!acts.canRiichi ? 'disabled' : ''}>
            ${ICO.riichiTilt}<span>리치 선언패 꺾기</span>
          </button>
          ${
            s.mode === '3p'
              ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-ed-pt-kita" ${!acts.canKita ? 'disabled' : ''}>${esc(relativeSeatLabel(actSeat, s.heroSeat, pnum))} 北 빼기</button>`
              : ''
          }
        </div>
        <div class="pr-ed-ctx-row">
          ${
            acts.chiSeat
              ? `<button type="button" class="pr-btn pr-btn-sm" data-ed-pt-call="chi" data-seat="${acts.chiSeat.seat}" ${!acts.chiSeat.enabled ? `disabled title="${esc(acts.chiSeat.reason || '')}"` : ''}>${esc(relativeSeatLabel(acts.chiSeat.seat, s.heroSeat, pnum))} 치</button>`
              : ''
          }
          ${ponBtns}
        </div>
        <div class="pr-ed-ctx-row">
          ${kanBtns}
          <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-pt-selfkan" ${!acts.canSelfKan ? 'disabled' : ''}>${esc(relativeSeatLabel(actSeat, s.heroSeat, pnum))} 암/가깡</button>
        </div>
      </div>
    `;
  }

  private renderContextPanelHtml(val: ReturnType<typeof validateScenario>, pt: PlaythroughState): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const c = this.cursor;

    if (this.editMode === 'playthrough' && (c.kind === 'river_add' || c.kind === 'river_tile')) {
      return this.renderPlaythroughContextHtml(val, pt);
    }

    if (c.kind === 'river_tile') {
      const st = s.seats[c.seat];
      const rIdx = st ? st.river.findIndex((r) => r.id === c.tileId) : -1;
      const rt = rIdx >= 0 ? st.river[rIdx] : null;
      if (!rt) return '';

      const hasOpen = st.melds.some((m) => isOpenMeld(m));
      const otherSeats = Array.from({ length: pnum }, (_, i) => i).filter((i) => i !== c.seat);
      const caller = otherSeats.includes(c.callerSeat)
        ? c.callerSeat
        : defaultCallerSeat(c.seat, s.heroSeat, pnum);
      const canChi = s.mode === '4p' && caller === (c.seat + 1) % 4;

      const furoStrip = rt.calledByMeldId
        ? `<div class="pr-ed-ctx-row">
            <span class="pr-pill is-accent">${esc(this.seatShortTitle(rt.calledBySeat ?? caller))} 후로 연결됨</span>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-rv-jump-meld">후로 편집</button>
          </div>`
        : `<div class="pr-ed-ctx-row is-furo-call">
            <span class="pr-ed-ctx-lbl">후로</span>
            <div class="pr-ed-chip-inline">
              ${otherSeats
                .map(
                  (os) =>
                    `<button type="button" class="pr-ed-mini-chip${caller === os ? ' is-on' : ''}" data-ed-rv-caller="${os}">${esc(this.seatShortTitle(os))}</button>`,
                )
                .join('')}
            </div>
            <div class="pr-ed-chip-inline">
              ${s.mode === '4p' ? `<button type="button" class="pr-btn pr-btn-sm" data-ed-rv-call="chi" ${!canChi ? 'disabled title="치는 상가의 버림패에서만 가능"' : ''}>치</button>` : ''}
              <button type="button" class="pr-btn pr-btn-sm" data-ed-rv-call="pon">퐁</button>
              <button type="button" class="pr-btn pr-btn-sm" data-ed-rv-call="daiminkan">대명깡</button>
            </div>
          </div>`;

      const triggerBtnHtml =
        !rt.calledByMeldId && c.seat !== s.heroSeat && rIdx === st.river.length - 1
          ? `<div class="pr-ed-ctx-row">
              <button type="button" class="pr-ed-tog-pill${s.turn.kind === 'opp_discard' && s.turn.triggerSeat === c.seat ? ' is-on' : ''}" id="pr-ed-rv-toggle-trigger" title="이 타패에 대한 치·퐁·깡·론·스킵(미노가시) 판단을 AI로 분석합니다">
                <span>이 타패 대응 분석 (후로·론·스킵)</span>
              </button>
            </div>`
          : '';

      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-ctx-row">
            <button type="button" class="pr-btn pr-btn-sm" data-ed-rv-act="left" ${rIdx === 0 ? 'disabled' : ''}>◀ 앞으로</button>
            <button type="button" class="pr-btn pr-btn-sm" data-ed-rv-act="right" ${rIdx >= st.river.length - 1 ? 'disabled' : ''}>▶ 뒤로</button>
            <div class="pr-ed-seg-mini" role="group" aria-label="테다시 쯔모기리 토글">
              <button type="button" class="pr-ed-seg-btn${!rt.tsumogiri ? ' is-on' : ''}" data-ed-rv-set-tsumo="0">테다시</button>
              <button type="button" class="pr-ed-seg-btn${rt.tsumogiri ? ' is-on' : ''}" data-ed-rv-set-tsumo="1">쯔모기리</button>
            </div>
            <button type="button" class="pr-ed-tog-pill${rt.riichi ? ' is-on' : ''}" data-ed-rv-act="riichi" ${hasOpen && !rt.riichi ? 'disabled title="오픈 후로로 리치 불가"' : ''} aria-pressed="${rt.riichi ? 'true' : 'false'}">
              ${ICO.riichiTilt}<span>리치 선언패 꺾기</span>
            </button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-ed-rv-act="delete">삭제</button>
          </div>
          ${triggerBtnHtml}
          ${furoStrip}
        </div>
      `;
    }

    if (c.kind === 'river_add') {
      const seat = c.seat;
      const st = s.seats[seat];
      const hasOpen = st.melds.some((m) => isOpenMeld(m));
      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-ctx-row">
            <div class="pr-ed-seg-mini" role="group" aria-label="버림패 입력 방식">
              <button type="button" class="pr-ed-seg-btn${!this.riverInputTsumogiri ? ' is-on' : ''}" data-ed-rv-tsumogiri="0">테다시</button>
              <button type="button" class="pr-ed-seg-btn${this.riverInputTsumogiri ? ' is-on' : ''}" data-ed-rv-tsumogiri="1">쯔모기리</button>
            </div>
            <button type="button" class="pr-ed-tog-pill${this.riverInputRiichi ? ' is-on' : ''}" id="pr-ed-rv-add-riichi-tog" ${hasOpen ? 'disabled' : ''} aria-pressed="${this.riverInputRiichi ? 'true' : 'false'}">
              ${ICO.riichiTilt}<span>리치 선언패 꺾기</span>
            </button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-rv-pop-last" ${st.river.length === 0 ? 'disabled' : ''}>끝 1장 삭제</button>
            ${
              s.mode === '3p'
                ? `<span class="pr-ed-pop-kita">北 <button type="button" class="pr-btn pr-btn-sm" data-ed-kita-delta="${seat}" data-delta="-1" ${st.kitaCount <= 0 ? 'disabled' : ''}>−</button><b>${st.kitaCount}</b><button type="button" class="pr-btn pr-btn-sm" data-ed-kita-delta="${seat}" data-delta="1" ${st.kitaCount >= 4 || (val.remainingByTile['N'] ?? 0) <= 0 ? 'disabled' : ''}>+</button></span>`
                : ''
            }
          </div>
        </div>
      `;
    }

    if (c.kind === 'meld_add') {
      const seat = c.seat;
      const repMeld =
        this.replacingMeld && this.replacingMeld.seat === seat
          ? s.seats[seat]?.melds.find((x) => x.id === this.replacingMeld!.meldId) ?? null
          : null;
      if (this.replacingMeld && !repMeld) this.replacingMeld = null;
      const baseK = tileKind(this.furoBaseTile);
      const isHonor = baseK >= 27;
      const canChi = s.mode === '4p' && !isHonor;
      const hasRedOpt =
        s.akaEnabled &&
        ((s.mode === '4p' && baseK >= 2 && baseK <= 6) ||
          (baseK >= 11 && baseK <= 15) ||
          (baseK >= 20 && baseK <= 24));
      const tapWord = isTouchDevice() ? '탭' : '클릭';

      let tapCardsHtml = '';
      if (this.furoTapAction) {
        const opts = this.buildFuroOptsForSeat(seat, this.furoTapAction, val.remainingByTile);
        const dirs: FuroDir[] = ['left', 'up', 'right', 'down'];
        const cards = dirs
          .map((d) => opts[d])
          .filter((x): x is FuroDirOption => Boolean(x))
          .map(
            (opt) => `
              <button type="button" class="pr-furo-tap-card${opt.disabled ? ' is-disabled' : ''}" data-ed-furo-tap-dir="${opt.dir}" ${opt.disabled ? 'disabled' : ''}>
                ${renderFuroOptionPreview(opt)}
                <strong>${esc(opt.label)}</strong>
                <span>${esc(opt.disabledReason || opt.subLabel)}</span>
              </button>
            `,
          )
          .join('');
        tapCardsHtml = `<div class="pr-furo-tap-grid">${cards || '<span class="pr-muted">가능한 조합 없음</span>'}</div>`;
      }

      const repKindLbl: Record<string, string> = {
        chi: '치',
        pon: '퐁',
        daiminkan: '대명깡',
        kakan: '가깡',
        ankan: '암깡',
      };

      return `
        <div class="pr-ed-ctx-box">
          ${
            repMeld
              ? `<div class="pr-ed-ctx-row" style="justify-content:space-between;background:rgba(99,102,241,0.12);padding:4px 8px;border-radius:7px;">
                  <span style="font-size:0.74rem;font-weight:700;">후로패 변경 중 · 기존 ${esc(repKindLbl[repMeld.type] || '후로')} (${esc(repMeld.tiles.map(formatTileCodeZ).join(' '))})</span>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-meld-replace-cancel">취소</button>
                </div>`
              : ''
          }
          <div class="pr-ed-ctx-row" style="justify-content:space-between;">
            <div class="pr-ed-chip-inline">
              ${Array.from({ length: pnum }, (_, si) => `
                <button type="button" class="pr-ed-mini-chip${seat === si ? ' is-on' : ''}" data-ed-meld-owner="${si}">${esc(this.seatShortTitle(si))}</button>
              `).join('')}
            </div>
            ${
              hasRedOpt
                ? `<label class="pr-ed-check"><input type="checkbox" id="pr-ed-furo-red" ${this.furoUseRed ? 'checked' : ''} /><span>적5</span></label>`
                : ''
            }
          </div>
          <div class="pr-furo-dock is-compact">
            <div class="pr-furo-base">
              ${renderPalTile(this.furoBaseTile, 'is-xs')}
              <strong>${esc(formatTileCodeZ(this.furoBaseTile))}</strong>
            </div>
            <div class="pr-furo-levers">
              ${
                s.mode === '4p'
                  ? `<button type="button" class="pr-furo-lever-btn is-chi${this.furoTapAction === 'chi' ? ' is-open' : ''}" data-furo-lever="chi" ${!canChi ? 'disabled' : ''}>
                      <span class="pr-furo-joy"><i></i></span><span>치</span>
                    </button>`
                  : ''
              }
              <button type="button" class="pr-furo-lever-btn is-pon${this.furoTapAction === 'pon' ? ' is-open' : ''}" data-furo-lever="pon">
                <span class="pr-furo-joy"><i></i></span><span>퐁</span>
              </button>
              <button type="button" class="pr-furo-lever-btn is-kan${this.furoTapAction === 'kan' ? ' is-open' : ''}" data-furo-lever="kan">
                <span class="pr-furo-joy"><i></i></span><span>깡</span>
              </button>
            </div>
          </div>
          <div class="pr-furo-hint">${esc(
            repMeld
              ? `키패드에서 새 패를 고른 뒤 치 · 퐁 · 깡을 ${tapWord}해 교체`
              : `레버를 꾹 눌러 드래그하거나 짧게 ${tapWord}해서 방향 선택`,
          )}</div>
          ${tapCardsHtml}
        </div>
      `;
    }

    if (c.kind === 'meld_edit') {
      const st = s.seats[c.seat];
      const mIdx = st.melds.findIndex((x) => x.id === c.meldId);
      const m = mIdx >= 0 ? st.melds[mIdx] : null;
      if (!m) return '';
      const fromChoices: Array<{ label: string; seat: number; offset: 1 | 2 | 3 }> =
        pnum === 3
          ? [
              { label: '상가(좌)', seat: (c.seat + 2) % 3, offset: 3 },
              { label: '하가(우)', seat: (c.seat + 1) % 3, offset: 1 },
            ]
          : [
              { label: '상가(좌)', seat: (c.seat + 3) % 4, offset: 3 },
              { label: '대면(중)', seat: (c.seat + 2) % 4, offset: 2 },
              { label: '하가(우)', seat: (c.seat + 1) % 4, offset: 1 },
            ];
      const linkedIdx =
        m.type !== 'ankan' && m.fromSeat != null && m.riverTileId
          ? s.seats[m.fromSeat].river.findIndex((r) => r.id === m.riverTileId)
          : -1;
      const linkedLen = m.fromSeat != null ? s.seats[m.fromSeat].river.length : 0;
      const canKakanPon = (() => {
        if (m.type !== 'pon' || val.totalKans >= 4) return false;
        const b = baseTileCode(m.tiles[0]);
        const red = b === '5m' || b === '5p' || b === '5s' ? `${b}r` : '';
        const pool = computeFuroAvailablePool(s, c.seat, val.remainingByTile);
        return (pool[b] ?? 0) + (red ? pool[red] ?? 0 : 0) >= 1;
      })();
      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-ctx-row">
            <button type="button" class="pr-btn pr-btn-sm" data-ed-meld-move="-1" ${mIdx === 0 ? 'disabled' : ''}>◀ 앞으로</button>
            <button type="button" class="pr-btn pr-btn-sm" data-ed-meld-move="1" ${mIdx >= st.melds.length - 1 ? 'disabled' : ''}>▶ 뒤로</button>
            ${
              m.type !== 'ankan'
                ? `<div class="pr-ed-seg-mini">
                    ${fromChoices
                      .map((fc) => {
                        const dis = m.type === 'chi' && fc.offset !== 3;
                        return `<button type="button" class="pr-ed-seg-btn${m.fromSeat === fc.seat ? ' is-on' : ''}" data-ed-meld-from="${fc.seat}" ${dis ? 'disabled' : ''}>${fc.label}</button>`;
                      })
                      .join('')}
                  </div>`
                : '<span class="pr-muted" style="font-size:0.74rem">암깡 (멘젠 유지)</span>'
            }
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-meld-replace" title="이 후로패의 패 구성·종류를 교체">후로패 변경</button>
            ${canKakanPon ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-accent" id="pr-ed-meld-kakan">+ 가깡</button>` : ''}
            <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-meld-del">삭제</button>
          </div>
          ${
            m.type === 'chi'
              ? `<div class="pr-ed-ctx-row">
                  <span class="pr-ed-ctx-lbl">울음패(눕힘)</span>
                  <div class="pr-ed-seg-mini">
                    ${m.tiles
                      .map(
                        (tc) =>
                          `<button type="button" class="pr-ed-seg-btn${m.called === tc ? ' is-on' : ''}" data-ed-meld-called="${esc(tc)}">${esc(formatTileCodeZ(tc))}</button>`,
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }
          ${
            linkedIdx >= 0
              ? `<div class="pr-ed-ctx-row">
                  <span class="pr-ed-ctx-lbl">상대 강 #${linkedIdx + 1}</span>
                  <button type="button" class="pr-btn pr-btn-sm" data-ed-meld-rshift="-1" ${linkedIdx === 0 ? 'disabled' : ''}>◀ 앞으로</button>
                  <button type="button" class="pr-btn pr-btn-sm" data-ed-meld-rshift="1" ${linkedIdx >= linkedLen - 1 ? 'disabled' : ''}>▶ 뒤로</button>
                </div>`
              : ''
          }
        </div>
      `;
    }

    if (c.kind === 'dora') {
      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-ctx-row">
            <span class="pr-ed-ctx-lbl">현재 도라표시패</span>
            <div class="pr-ed-dora-row">
              ${s.doraIndicators
                .map(
                  (dt, idx) =>
                    `<button type="button" class="pr-ed-dora-chip" data-ed-dora-del="${idx}" title="클릭 시 삭제">${renderPalTile(dt, 'is-xs')}<span>×</span></button>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      `;
    }

    if (c.kind === 'kita' && s.mode === '3p') {
      const remN = val.remainingByTile['N'] ?? 0;
      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-kita-grid">
            ${s.seats
              .map((st, si) => {
                const isFoc = c.seat === si;
                const maxForSeat = Math.min(4, st.kitaCount + remN);
                return `
                  <div class="pr-ed-kita-row${isFoc ? ' is-focused' : ''}">
                    <span class="pr-ed-kita-seat-lbl">${esc(this.seatShortTitle(si))}</span>
                    <div class="pr-ed-kita-nums">
                      ${[0, 1, 2, 3, 4]
                        .map(
                          (cnt) =>
                            `<button type="button" class="pr-ed-kita-num${st.kitaCount === cnt ? ' is-on' : ''}" data-ed-kita-set="${si}" data-cnt="${cnt}" ${cnt > maxForSeat ? 'disabled' : ''}>${cnt}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `;
    }

    if (c.kind === 'opp_hand') {
      const ost = s.seats[c.seat];
      const need = expectedConcealedCount(ost.melds.length);
      const oppShort = formatShorthandTiles(ost.hand);
      return `
        <div class="pr-ed-ctx-box">
          <div class="pr-ed-ctx-row" style="justify-content:space-between;">
            <span class="pr-ed-ctx-lbl">${ost.handPinned ? `직접 지정 (${ost.hand.length}/${need})` : '비공개 상태'}</span>
          </div>
          <div class="pr-ed-ctx-row">
            <button type="button" class="pr-btn pr-btn-sm${!ost.handPinned && ost.hand.length === 0 ? ' pr-btn-primary' : ''}" id="pr-ed-opp-keep-hidden">비공개 상태로 두기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-opp-autofill">채워넣기 (${need}장)</button>
            ${ost.hand.length > 0 ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-opp-clear">비우기</button>` : ''}
          </div>
          <div class="pr-ed-short-row">
            <input type="text" id="pr-ed-opp-short-inp" class="pr-input pr-input-sm" value="${esc(oppShort)}" placeholder="상대 손패 속기 (예: 123m456p789s1112z)" spellcheck="false" autocomplete="off" />
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-opp-short-apply">적용</button>
          </div>
          ${
            ost.hand.length > 0
              ? `<div class="pr-ed-opp-chips">${ost.hand
                  .map(
                    (tc, idx) =>
                      `<button type="button" class="pr-ed-dora-chip" data-ed-opp-del="${idx}" title="클릭 시 삭제">${renderPalTile(tc, 'is-xs')}</button>`,
                  )
                  .join('')}</div>`
              : `<div class="pr-muted" style="font-size:0.71rem">비공개 상태에서는 복기·이어 치기 시 남은 비공개 패를 자동으로 자연스럽게 구성·셔플합니다.</div>`
          }
        </div>
      `;
    }

    // Default: 'hand' context
    const handSlotIdx = c.kind === 'hand' ? c.slotIdx : null;
    const isSlot = handSlotIdx !== null;
    const heroSt = s.seats[s.heroSeat];
    const selHandTile = isSlot
      ? handSlotIdx === -1
        ? s.turn.drawnTile
        : heroSt.hand[handSlotIdx] ?? null
      : null;
    const kakanPonMeld =
      selHandTile && val.totalKans < 4
        ? heroSt.melds.find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(selHandTile)) ?? null
        : null;
    const canHandAnkan = (() => {
      if (!selHandTile || val.totalKans >= 4 || kakanPonMeld) return false;
      const b = baseTileCode(selHandTile);
      let cnt = heroSt.hand.filter((t) => baseTileCode(t) === b).length;
      if (s.turn.kind === 'self_tsumo' && s.turn.drawnTile && baseTileCode(s.turn.drawnTile) === b) cnt += 1;
      return cnt >= 4;
    })();
    const remN = val.remainingByTile['N'] ?? 0;
    const kitaQuickRow =
      s.mode === '3p'
        ? `<div class="pr-ed-ctx-row pr-ed-kita-quick-strip">
            <span class="pr-ed-ctx-lbl">北 빼기</span>
            ${s.seats
              .map(
                (st, si) => `
                  <span class="pr-ed-pop-kita">
                    <span class="pr-muted">${esc(relativeSeatLabel(si, s.heroSeat, pnum))}</span>
                    <button type="button" class="pr-btn pr-btn-sm" data-ed-kita-delta="${si}" data-delta="-1" ${st.kitaCount <= 0 ? 'disabled' : ''}>−</button>
                    <b>${st.kitaCount}</b>
                    <button type="button" class="pr-btn pr-btn-sm" data-ed-kita-delta="${si}" data-delta="1" ${st.kitaCount >= 4 || remN <= 0 ? 'disabled' : ''}>+</button>
                  </span>
                `,
              )
              .join('')}
          </div>`
        : '';

    const handDiscardLbl =
      isSlot && s.turn.drawnTile
        ? handSlotIdx === -1
          ? '이 패 버리기 (쯔모기리)'
          : '이 패 버리기 (테다시)'
        : '이 패 버리기';

    return `
      <div class="pr-ed-ctx-box">
        <div class="pr-ed-ctx-row">
          ${
            isSlot
              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-hand-discard-pt">${handDiscardLbl}</button>`
              : ''
          }
          ${
            kakanPonMeld
              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-accent" id="pr-ed-hand-kakan">가깡</button>`
              : ''
          }
          ${
            canHandAnkan
              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-accent" id="pr-ed-hand-ankan">암깡</button>`
              : ''
          }
          ${
            isSlot && handSlotIdx !== -1 && s.turn.kind === 'self_tsumo'
              ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-ed-hand-make-drawn">쯔모패로</button>`
              : ''
          }
          ${isSlot ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-hand-del-slot">삭제</button>` : ''}
          <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-hand-sort">정렬</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-hand-clear">손패 비우기</button>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-rivers-clear">버림패 비우기</button>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-all-clear">전체 비우기</button>
          <button type="button" class="pr-btn pr-btn-sm" data-ed-open-meldadd="${s.heroSeat}">+ 후로</button>
        </div>
        ${kitaQuickRow}
      </div>
    `;
  }

  private renderDockRoundHtml(val: ReturnType<typeof validateScenario>): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const oppSeats = Array.from({ length: pnum }, (_, i) => i).filter((i) => i !== s.heroSeat);
    const targetSum = pnum === 3 ? 105000 : 100000;
    const curSum = s.seats.reduce((a, b) => a + b.score, 0) + s.kyotaku * 1000;
    const diff = targetSum - curSum;
    const roundLabelKo = `${WIND_KO[s.bakaze]}${s.kyoku}국`;

    return `
      <div class="pr-ed-round-pane">
        <div class="pr-ed-round-grid">
          <div class="pr-ed-rline pr-ed-rline-rule">
            <span class="pr-ed-rhead">규칙</span>
            <div class="pr-ed-rctrl">
              <div class="pr-ed-seg-mini">
                <button type="button" class="pr-ed-seg-btn${s.roundType === 1 ? ' is-on' : ''}" data-ed-rule-val="1">일국전</button>
                <button type="button" class="pr-ed-seg-btn${s.roundType === 2 ? ' is-on' : ''}" data-ed-rule-val="2">동풍전</button>
                <button type="button" class="pr-ed-seg-btn${s.roundType === 3 ? ' is-on' : ''}" data-ed-rule-val="3">반장전</button>
              </div>
              <label class="pr-ed-check"><input type="checkbox" id="pr-ed-aka" ${s.akaEnabled ? 'checked' : ''} /><span>적도라</span></label>
            </div>
          </div>

          <div class="pr-ed-rline">
            <span class="pr-ed-rhead">국 · 봉</span>
            <div class="pr-ed-rctrl">
              <span class="pr-ed-stepper">
                <button type="button" class="pr-btn pr-btn-sm" data-ed-kyoku-step="-1">◀</button>
                <b class="pr-ed-kyoku-val">${roundLabelKo}</b>
                <button type="button" class="pr-btn pr-btn-sm" data-ed-kyoku-step="1">▶</button>
              </span>
              <span class="pr-ed-stepper">본 <button type="button" class="pr-btn pr-btn-sm" data-ed-honba="-1" ${s.honba <= 0 ? 'disabled' : ''}>−</button><b>${s.honba}</b><button type="button" class="pr-btn pr-btn-sm" data-ed-honba="1">+</button></span>
              <span class="pr-ed-stepper">공 <button type="button" class="pr-btn pr-btn-sm" data-ed-kyotaku="-1" ${s.kyotaku <= 0 ? 'disabled' : ''}>−</button><b>${s.kyotaku}</b><button type="button" class="pr-btn pr-btn-sm" data-ed-kyotaku="1">+</button></span>
            </div>
          </div>

          <div class="pr-ed-rline">
            <span class="pr-ed-rhead">내 자풍</span>
            <div class="pr-ed-rctrl">
              <div class="pr-ed-seg-mini" role="group" aria-label="내 자풍 선택">
                ${Array.from({ length: pnum }, (_, wi) => {
                  const curHeroWind = (s.heroSeat - s.oya + pnum) % pnum;
                  const wLbl = ['동', '남', '서', '북'][wi] ?? '동';
                  return `<button type="button" class="pr-ed-seg-btn${curHeroWind === wi ? ' is-on' : ''}" data-ed-hero-wind="${wi}">${wLbl}</button>`;
                }).join('')}
              </div>
              <span class="pr-muted pr-ed-desk-only" style="font-size:0.7rem">동·남·서·북 자동 순환</span>
              <div class="pr-ed-seg-mini pr-ed-mob-turn-inline" role="group" aria-label="차례">
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'self_tsumo' ? ' is-on' : ''}" data-ed-turn="self_tsumo">쯔모</button>
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'self_after_call' ? ' is-on' : ''}" data-ed-turn="self_after_call">후로</button>
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'opp_discard' ? ' is-on' : ''}" data-ed-turn="opp_discard">타패</button>
              </div>
            </div>
          </div>

          <div class="pr-ed-rline pr-ed-rline-turn-desk">
            <span class="pr-ed-rhead">차례</span>
            <div class="pr-ed-rctrl" style="flex:1">
              <div class="pr-ed-seg-mini" style="width:100%;display:grid;grid-template-columns:1fr 1fr 1fr;">
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'self_tsumo' ? ' is-on' : ''}" data-ed-turn="self_tsumo">내 쯔모</button>
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'self_after_call' ? ' is-on' : ''}" data-ed-turn="self_after_call">후로 직후</button>
                <button type="button" class="pr-ed-seg-btn${s.turn.kind === 'opp_discard' ? ' is-on' : ''}" data-ed-turn="opp_discard">상대 타패</button>
              </div>
            </div>
          </div>

          ${
            s.turn.kind === 'opp_discard'
              ? `<div class="pr-ed-rline">
                  <span class="pr-ed-rhead">타패자</span>
                  <div class="pr-ed-rctrl">
                    ${oppSeats
                      .map((os) => {
                        const last = s.seats[os].river.at(-1);
                        return `<button type="button" class="pr-ed-mini-chip${s.turn.triggerSeat === os ? ' is-on' : ''}" data-ed-trigger-seat="${os}">${esc(this.seatShortTitle(os))}${last ? ` ${formatTileCodeZ(last.tile)}` : ''}</button>`;
                      })
                      .join('')}
                  </div>
                </div>`
              : ''
          }
        </div>

        <div class="pr-ed-scores-sec">
          <div class="pr-ed-scores-head">
            <strong>점수 · 리치 · 이름</strong>
            <div class="pr-ed-chip-inline">
              <span class="pr-ed-sum-badge${diff === 0 ? ' is-ok' : ''}" id="pr-ed-live-sum">${curSum.toLocaleString()}${diff !== 0 ? ` (${diff > 0 ? '+' : ''}${diff.toLocaleString()})` : ' ✓'}</span>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-score-reset">초기화</button>
            </div>
          </div>

          <div class="pr-ed-scores-grid">
            ${s.seats
              .map((st, si) => {
                const isFoc = this.scoreFocusSeat === si;
                const hasOpen = st.melds.some((m) => isOpenMeld(m));
                const hundreds = Math.trunc(st.score / 100);
                return `
                  <div class="pr-ed-score-card${isFoc ? ' is-focused' : ''}">
                    <div class="pr-ed-sc-top">
                      <span class="pr-ed-score-wind${si === s.oya ? ' is-oya' : ''}">${seatWindChar(si, s.oya, pnum)}</span>
                      <input type="text" class="pr-input pr-input-sm pr-ed-name-inp" data-ed-name-seat="${si}" value="${esc(st.name)}" placeholder="${esc(relativeSeatLabel(si, s.heroSeat, pnum))}" />
                      <label class="pr-ed-check" title="${hasOpen ? '오픈 후로로 리치 불가' : '리치 상태'}">
                        <input type="checkbox" data-ed-seat-riichi="${si}" ${st.riichi ? 'checked' : ''} ${hasOpen ? 'disabled' : ''} />
                        <span>리치</span>
                      </label>
                      ${
                        s.mode === '3p'
                          ? `<span class="pr-ed-pop-kita">北<button type="button" class="pr-btn pr-btn-sm" data-ed-sc-kita="${si}" data-delta="-1" ${st.kitaCount <= 0 ? 'disabled' : ''}>−</button><b>${st.kitaCount}</b><button type="button" class="pr-btn pr-btn-sm" data-ed-sc-kita="${si}" data-delta="1" ${st.kitaCount >= 4 || (val.remainingByTile['N'] ?? 0) <= 0 ? 'disabled' : ''}>+</button></span>`
                          : ''
                      }
                    </div>
                    <div class="pr-ed-sc-bot">
                      <button type="button" class="pr-btn pr-btn-sm" data-ed-score-nudge="${si}" data-delta="-1000">−1k</button>
                      <button type="button" class="pr-btn pr-btn-sm" data-ed-score-nudge="${si}" data-delta="-100">−100</button>
                      <label class="pr-ed-score-box">
                        <input type="number" step="1" class="pr-ed-score-h-inp" id="pr-ed-sc-inp-${si}" data-ed-score-h="${si}" value="${hundreds}" />
                        <small>00</small>
                      </label>
                      <button type="button" class="pr-btn pr-btn-sm" data-ed-score-nudge="${si}" data-delta="100">+100</button>
                      <button type="button" class="pr-btn pr-btn-sm" data-ed-score-nudge="${si}" data-delta="1000">+1k</button>
                      <button type="button" class="pr-btn pr-btn-sm pr-ed-autofill-one${diff !== 0 ? ' is-lit' : ''}" data-ed-autofill-seat="${si}" title="합계 ${targetSum.toLocaleString()} 자동 보정">합계 보정</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      </div>
    `;
  }

  private renderDockResultHtml(val: ReturnType<typeof validateScenario>): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const hasAi = this.aiResults.some((r) => Boolean(r.response?.ok));

    let resultsHtml = `<div class="pr-ed-empty-ai">하단의 <strong>AI 분석</strong>을 누르면 현재 국면의 추천 타패·방총률·멀티모델 비교가 여기에 표시됩니다.</div>`;
    if (this.aiResults.length > 0) {
      const primary = this.aiResults[this.aiFocusModelIdx] ?? this.aiResults[0];
      const okList = this.aiResults.filter((r) => Boolean(r.response?.ok));
      const tabs = this.aiResults
        .map((item, idx) => {
          const mc = modelColorForVersion(item.target.modelVersion);
          const best = item.response?.ok ? fmtActionKo(item.response.best) : '오류';
          return `<button type="button" class="pr-ed-res-tab${idx === this.aiFocusModelIdx ? ' is-on' : ''}" data-ed-res-idx="${idx}" style="--mc:${mc}"><span class="pr-ed-mdot"></span><span>${esc(item.target.shortLabel)}</span><strong>${esc(best)}</strong></button>`;
        })
        .join('');

      if (primary?.response?.ok) {
        const others = okList.filter((x) => x !== primary);
        const cands = primary.response.candidates.slice(0, 7);
        const tenpaiHtml =
          Array.isArray(primary.response.tenpai) && primary.response.tenpai.length > 0
            ? `<div class="pr-ed-tenpai-row"><span class="pr-muted">텐파이 예상</span>${primary.response.tenpai
                .map((tp, oIdx) => {
                  const oppSeat = (s.heroSeat + oIdx + 1) % pnum;
                  return `<span class="pr-pill">${esc(relativeSeatLabel(oppSeat, s.heroSeat, pnum))} ${Math.round(Number(tp || 0) * 100)}%</span>`;
                })
                .join('')}</div>`
            : '';

        resultsHtml = `
          <div class="pr-ed-res-head">
            <div style="display:flex;align-items:center;gap:6px;">
              <strong>AI 분석 결과</strong>
              <span class="pr-ed-auto-saved-pill">자동 기록됨</span>
            </div>
            <span class="pr-muted" style="font-size:0.72rem">${primary.response.elapsed_ms}ms</span>
          </div>
          <div class="pr-ed-res-tabs">${tabs}</div>
          ${tenpaiHtml}
          <div class="pr-ed-cand-list">
            ${cands
              .map((c, idx) => {
                const prob = Math.max(0, Math.min(1, Number(c.prob || 0)));
                const pct = (prob * 100).toFixed(1);
                const di = c.deal_in != null && c.deal_in >= 0.005 ? `${(c.deal_in * 100).toFixed(1)}%` : '';
                const tc = actionBaseTile(c.action);
                const normKey = normalizeActionKey(c.action);
                const comps = others
                  .map((om) => {
                    const oc = om.response?.candidates ?? [];
                    const mi = oc.findIndex((x) => normalizeActionKey(x.action) === normKey);
                    const mp = mi >= 0 ? Math.round((oc[mi].prob || 0) * 100) : 0;
                    const mc = modelColorForVersion(om.target.modelVersion);
                    return `<span class="pr-ed-comp-badge${mi === 0 ? ' is-top' : ''}" style="--mc:${mc}"><i></i>${esc(om.target.shortLabel)} ${mp}%</span>`;
                  })
                  .join('');
                return `
                  <div class="pr-ed-cand-row${idx === 0 ? ' is-best' : ''}">
                    <div class="pr-ed-cand-act">
                      <span class="pr-ed-cand-rank">#${idx + 1}</span>
                      ${tc ? renderPalTile(tc, 'is-xs') : ''}
                      <strong>${esc(fmtActionKo(c.action))}</strong>
                      ${di ? `<span class="pr-ed-di-pill">방총 ${di}</span>` : ''}
                    </div>
                    <div class="pr-ed-cand-bar-box">
                      <div class="pr-ed-cand-track"><div class="pr-ed-cand-fill" style="width:${Math.min(100, prob * 100).toFixed(1)}%"></div></div>
                      <strong class="pr-ed-cand-pct">${pct}%</strong>
                    </div>
                    ${comps ? `<div class="pr-ed-cand-comps">${comps}</div>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      } else {
        resultsHtml = `<div class="pr-ed-res-tabs">${tabs}</div><div class="pr-ed-val is-err">${esc(primary?.error || 'AI 분석 실패')}</div>`;
      }
    }

    return `
      <div class="pr-ed-res-pane">
        <div class="pr-ed-share-grid">
          ${hasAi ? `<button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-open-viewer">${ICO.viewer}<span>복기 뷰어</span></button>` : ''}
          ${hasAi ? `<button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-save-library">${ICO.save}<span>기록 저장</span></button>` : ''}
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-share-png">${ICO.image}<span>이미지</span></button>
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-copy-json" ${!val.ok ? 'disabled' : ''}>${ICO.copy}<span>JSON 복사</span></button>
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-dl-json" ${!val.ok ? 'disabled' : ''}>${ICO.download}<span>JSON</span></button>
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-open-tenhou" ${!val.ok ? 'disabled' : ''}>${ICO.external}<span>천봉 열기</span></button>
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-copy-mjai" ${!val.ok ? 'disabled' : ''}>${ICO.copy}<span>MJAI 복사</span></button>
          <button type="button" class="pr-btn pr-btn-sm pr-ed-ico-btn" id="pr-ed-dl-mjai" ${!val.ok ? 'disabled' : ''}>${ICO.download}<span>MJAI</span></button>
        </div>
        ${resultsHtml}
      </div>
    `;
  }

  private renderBoardInnerHtml(val: ReturnType<typeof validateScenario>, pt: PlaythroughState): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const h = s.heroSeat;
    const roundLabel = `${WIND_KO[s.bakaze]}${s.kyoku}국`;
    const ruleTag = s.roundType === 1 ? '일국전' : s.roundType === 2 ? '동풍전' : '반장전';
    const ruleCls = s.roundType === 1 ? 'is-single' : s.roundType === 2 ? 'is-east' : 'is-south';

    const seatSlots: Array<{ seat: number; deg: number; isSelf: boolean; posCls: string }> =
      pnum === 3
        ? [
            { seat: h, deg: 0, isSelf: true, posCls: 'is-bottom' },
            { seat: (h + 1) % 3, deg: -90, isSelf: false, posCls: 'is-right' },
            { seat: (h + 2) % 3, deg: 90, isSelf: false, posCls: 'is-left' },
          ]
        : [
            { seat: h, deg: 0, isSelf: true, posCls: 'is-bottom' },
            { seat: (h + 1) % 4, deg: -90, isSelf: false, posCls: 'is-right' },
            { seat: (h + 2) % 4, deg: 180, isSelf: false, posCls: 'is-top' },
            { seat: (h + 3) % 4, deg: 90, isSelf: false, posCls: 'is-left' },
          ];

    const doraNeed = val.issues.some((i) => i.code === 'dora_missing');
    const riverNeedSeats = new Set<number>();
    const oppHandNeedSeats = new Set<number>();
    for (const iss of val.issues) {
      if (
        (iss.code === 'river_turn_mismatch' || iss.code === 'riichi_no_declare_tile' || iss.code === 'trigger_discard_missing') &&
        iss.focusSeat != null
      ) {
        riverNeedSeats.add(iss.focusSeat);
      }
      if (iss.code === 'opp_hand_count' && iss.focusSeat != null) {
        oppHandNeedSeats.add(iss.focusSeat);
      }
    }

    const seatGroupsHtml = seatSlots
      .map(({ seat, deg, isSelf }) => {
        const st = s.seats[seat];
        const isTriggerSeat = s.turn.kind === 'opp_discard' && s.turn.triggerSeat === seat;
        const isPtActiveSeat = this.editMode === 'playthrough' && pt.activeSeat === seat;
        const isRiverNeed = riverNeedSeats.has(seat);
        const isOppHandNeed = oppHandNeedSeats.has(seat);
        const rows: string[] = [];
        const totalItems = st.river.length + 1;
        const rowCount = Math.min(3, Math.max(1, Math.ceil(totalItems / 6)));
        for (let r = 0; r < rowCount; r++) {
          const start = r * 6;
          const end = r === 2 ? st.river.length : Math.min(st.river.length, start + 6);
          let items = '';
          for (let i = start; i < end; i++) {
            const rt = st.river[i];
            const isTrig = isTriggerSeat && i === st.river.length - 1;
            const cls = [
              'pr-ed-rv-tile-btn',
              rt.riichi ? 'is-riichi' : '',
              rt.tsumogiri ? 'is-tsumo' : '',
              rt.calledByMeldId ? 'is-called' : '',
              isTrig ? 'is-trigger' : '',
            ]
              .filter(Boolean)
              .join(' ');
            items += `<button type="button" class="${cls}" data-ed-rv-seat="${seat}" data-ed-rv-id="${esc(rt.id)}" title="${esc(`${formatTileCodeZ(rt.tile)}${rt.riichi ? ' (리치 선언패)' : ''}${rt.tsumogiri ? ' (쯔모기리)' : ' (테다시)'} · 우클릭: 전환 · 더블클릭: 되감기`)}">${renderRvTile(rt.tile, 'rv', `${rt.riichi ? 'is-side ' : ''}${rt.tsumogiri ? 'is-tsumogiri ' : ''}${rt.calledByMeldId ? 'is-called' : ''}`.trim())}</button>`;
          }
          const addHere = r === rowCount - 1 && (st.river.length < 18 || r === 2);
          if (addHere) {
            const needCls = isRiverNeed ? ' is-need-spot' : '';
            const plusLbl = isPtActiveSeat ? '?' : isRiverNeed ? '+1' : '+';
            const plusTip = isRiverNeed ? '이 자리에 버림패가 필요합니다 (클릭해 추가)' : '버림패 추가';
            items += `<button type="button" class="pr-ed-board-plus is-rv${isPtActiveSeat ? ' is-pt-active' : ''}${needCls}" data-ed-open-rvadd="${seat}" title="${plusTip}">${plusLbl}</button>`;
          }
          rows.push(`<div class="rv-river-row${end - start > 6 ? ' is-long' : ''}">${items}</div>`);
        }
        const riverHtml = `<div class="rv-river-box">${rows.join('')}</div>`;

        const kitaHtml =
          s.mode === '3p'
            ? `<button type="button" class="rv-kita-meld is-seat-pocket pr-ed-kita-btn${isSelf ? ' is-self-pocket' : ''}${st.kitaCount === 0 ? ' is-empty' : ''}" data-ed-kita-seat="${seat}" title="클릭해 북빼기(北) 개수 편집">${renderRvTile('N', 'opp')}<span class="rv-kita-mul">×<b>${st.kitaCount}</b></span></button>`
            : '';

        const meldsHtml = st.melds.map((m) => renderRvMeld(m, seat, pnum, 'opp', false)).join('');
        let floorRowHtml = '';
        if (!isSelf) {
          const needCnt = expectedConcealedCount(st.melds.length);
          const showFaces = this.revealOppHands && st.hand.length > 0;
          const tilesToShow = showFaces ? st.hand : Array.from({ length: needCnt }, () => 'back');
          const concHtml = tilesToShow.map((tc) => renderRvTile(tc, 'opp')).join('');
          floorRowHtml = `
            <div class="rv-opp-hand-row${st.melds.length ? '' : ' is-no-melds'}">
              <button type="button" class="rv-opp-conc pr-ed-opp-conc-btn${isOppHandNeed ? ' is-need-spot' : ''}" data-ed-open-opp="${seat}" title="${isOppHandNeed ? '상대 손패 장수가 부족합니다 (클릭해 수정)' : '클릭해 상대 손패 설정'}">${concHtml}</button>
              <div class="rv-opp-melds">
                ${meldsHtml}
                <button type="button" class="pr-ed-board-plus is-meld" data-ed-open-meldadd="${seat}" title="상대 후로 추가">+후로</button>
              </div>
            </div>
          `;
        } else {
          floorRowHtml = `
            <div class="pr-ed-self-floor-melds">
              <div class="rv-opp-melds">
                ${meldsHtml}
                <button type="button" class="pr-ed-board-plus is-meld" data-ed-open-meldadd="${seat}" title="내 후로 추가">+후로</button>
              </div>
            </div>
          `;
        }

        const seatDir = isSelf ? 'bottom' : deg === -90 ? 'right' : deg === 180 ? 'top' : 'left';
        return `
          <div class="rv-seat-group" data-seat-dir="${seatDir}" style="transform: rotate(${deg}deg);">
            ${riverHtml}
            ${kitaHtml}
            ${floorRowHtml}
          </div>
        `;
      })
      .join('');

    const compassEdgesHtml = seatSlots
      .map(({ seat, deg }) => {
        const st = s.seats[seat];
        const relWind = (seat - s.oya + pnum) % pnum;
        const isDealer = relWind === 0;
        const wTxt = COMPASS_WIND[relWind] ?? '東';
        const isPtTurn = this.editMode === 'playthrough' && pt.activeSeat === seat;
        return `
          <div class="rv-edge pr-ed-edge-wrap${isPtTurn ? ' is-pt-turn' : ''}" style="transform: rotate(${deg}deg);">
            ${isPtTurn ? '<div class="pr-ed-edge-turn" aria-hidden="true"></div>' : ''}
            ${st.riichi ? '<div class="rv-edge-riichi" title="리치"></div>' : ''}
            <div class="rv-edge-bar">
              <button type="button" class="rv-wind pr-ed-wind-btn${isDealer ? ' dealer' : ''}" data-ed-cycle-wind="${seat}" title="클릭해 동·남·서·북 자풍 순환">${wTxt}</button>
              <button type="button" class="rv-sc pr-ed-sc-btn" data-ed-open-score="${seat}" title="클릭해 점수·리치·이름 편집">${fmtScoreMiai(st.score)}</button>
            </div>
          </div>
        `;
      })
      .join('');

    const seatPlatesHtml = seatSlots
      .map(({ seat, posCls }) => {
        const st = s.seats[seat];
        const customName = st.name.trim();
        if (!customName) return '';
        const wTxt = seatWindKanji(seat, s.oya, pnum);
        return `
          <button type="button" class="pr-play-plate pr-ed-plate-btn ${posCls}${st.riichi ? ' is-riichi' : ''}" data-ed-open-score="${seat}" title="클릭해 점수·이름·리치 편집">
            <span>${esc(customName)} (${wTxt})</span>
            ${seat === s.oya ? '<b class="is-oya-tag">오야</b>' : ''}
          </button>
        `;
      })
      .join('');

    const doraSlotsHtml = Array.from({ length: 5 }, (_, i) => {
      const dt = s.doraIndicators[i];
      if (!dt && i === 0) {
        return `<span class="pr-ed-dora-q${this.cursor.kind === 'dora' ? ' is-editing' : ''}" aria-label="도라표시패 선택">?</span>`;
      }
      return renderRvTile(dt || 'back', 'cm');
    }).join('');

    return `
      ${seatGroupsHtml}
      <div class="rv-center-box pr-ed-center-box">
        <div class="rv-center-core">
          <button type="button" class="rv-core-rt-tag ${ruleCls} pr-ed-core-btn" data-ed-cycle-rule="1" title="클릭해 반장전·동풍전·일국전 전환">${ruleTag}</button>
          <button type="button" class="rv-dora-row pr-ed-dora-trigger${doraNeed ? ' is-need-spot' : ''}" data-ed-open-dora="1" title="${doraNeed ? '도라표시패 1장 이상 필요합니다 (클릭해 입력)' : '클릭해 도라표시패 편집'}">${doraNeed ? '<span class="pr-ed-dora-need-tag">도라 필요</span>' : ''}${doraSlotsHtml}</button>
          <button type="button" class="rv-round-name${s.honba > 0 ? ' has-honba' : ''} pr-ed-core-btn" data-ed-pop-round="1" title="클릭해 국 바로 변경">${roundLabel}</button>
          <div class="rv-center-meta"><span>남은 패 <b>${Math.max(0, val.remainingWall)}</b>장</span></div>
          <div class="rv-tenbo-row">
            <button type="button" class="rv-tenbo-item pr-ed-tenbo-btn${s.honba > 0 ? ' is-nonzero' : ''}" data-ed-pop-sticks="1" title="클릭해 본장·공탁 바로 변경">
              <span class="rv-tenbo is-honba" aria-hidden="true">${TENBO_HONBA_SVG}</span><b>×${s.honba}</b>
            </button>
            <button type="button" class="rv-tenbo-item pr-ed-tenbo-btn${s.kyotaku > 0 ? ' is-nonzero is-riichi' : ''}" data-ed-pop-sticks="1" title="클릭해 본장·공탁 바로 변경">
              <span class="rv-tenbo is-riichi" aria-hidden="true">${TENBO_RIICHI_SVG}</span><b>×${s.kyotaku}</b>
            </button>
          </div>
        </div>
        ${compassEdgesHtml}
      </div>
      ${seatPlatesHtml}
    `;
  }

  private renderCenterPopoverHtml(): string {
    const pop = this.centerPopover;
    if (!pop) return '';
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);

    if (pop.kind === 'round') {
      const winds: WindCode[] = ['E', 'S', 'W', 'N'];
      return `
        <div class="pr-ed-cpop" role="dialog" aria-label="국 바로 변경">
          <div class="pr-ed-cpop-head">
            <strong>국 변경 (${WIND_KO[s.bakaze]}${s.kyoku}국)</strong>
            <button type="button" class="pr-ed-cpop-x" data-ed-cpop-close="1" aria-label="닫기">✕</button>
          </div>
          <div class="pr-ed-cpop-row">
            ${winds
              .map(
                (w) =>
                  `<button type="button" class="pr-ed-mini-chip${s.bakaze === w ? ' is-on' : ''}" data-ed-cpop-bakaze="${w}">${WIND_KO[w]}장</button>`,
              )
              .join('')}
          </div>
          <div class="pr-ed-cpop-row">
            ${Array.from({ length: pnum }, (_, i) => i + 1)
              .map(
                (k) =>
                  `<button type="button" class="pr-ed-mini-chip${s.kyoku === k ? ' is-on' : ''}" data-ed-cpop-kyoku="${k}">${k}국</button>`,
              )
              .join('')}
          </div>
        </div>
      `;
    }

    if (pop.kind === 'sticks') {
      return `
        <div class="pr-ed-cpop" role="dialog" aria-label="본장 · 공탁 바로 변경">
          <div class="pr-ed-cpop-head">
            <strong>본장 · 공탁</strong>
            <button type="button" class="pr-ed-cpop-x" data-ed-cpop-close="1" aria-label="닫기">✕</button>
          </div>
          <div class="pr-ed-cpop-line">
            <span class="pr-ed-cpop-lbl"><span class="rv-tenbo is-honba" aria-hidden="true">${TENBO_HONBA_SVG}</span> 본장</span>
            <div class="pr-ed-chip-inline">
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-honba="-1" ${s.honba <= 0 ? 'disabled' : ''}>−</button>
              <b class="pr-ed-cpop-val">${s.honba}</b>
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-honba="1">+</button>
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-honba="reset" ${s.honba === 0 ? 'disabled' : ''}>0</button>
            </div>
          </div>
          <div class="pr-ed-cpop-line">
            <span class="pr-ed-cpop-lbl"><span class="rv-tenbo is-riichi" aria-hidden="true">${TENBO_RIICHI_SVG}</span> 공탁</span>
            <div class="pr-ed-chip-inline">
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-kyotaku="-1" ${s.kyotaku <= 0 ? 'disabled' : ''}>−</button>
              <b class="pr-ed-cpop-val">${s.kyotaku}</b>
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-kyotaku="1">+</button>
              <button type="button" class="pr-btn pr-btn-sm" data-ed-cpop-kyotaku="reset" ${s.kyotaku === 0 ? 'disabled' : ''}>0</button>
            </div>
          </div>
        </div>
      `;
    }

    // Score + Riichi + Name upright inline popover
    const si = Math.max(0, Math.min(pnum - 1, pop.seat));
    const st = s.seats[si];
    const hasOpen = st.melds.some((m) => isOpenMeld(m));
    const targetSum = pnum === 3 ? 105000 : 100000;
    const curSum = s.seats.reduce((a, b) => a + b.score, 0) + s.kyotaku * 1000;
    const diff = targetSum - curSum;
    const hundreds = Math.trunc(st.score / 100);
    return `
      <div class="pr-ed-cpop is-score" role="dialog" aria-label="점수 바로 변경">
        <div class="pr-ed-cpop-head">
          <strong>${esc(this.seatShortTitle(si))} 점수 · 설정</strong>
          <span class="pr-ed-sum-badge${diff === 0 ? ' is-ok' : ''}">${diff === 0 ? '합계 ✓' : `${diff > 0 ? '+' : ''}${diff.toLocaleString()}`}</span>
          <button type="button" class="pr-ed-cpop-x" data-ed-cpop-close="1" aria-label="닫기">✕</button>
        </div>
        <div class="pr-ed-cpop-row pr-ed-cpop-nudges">
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="-10000">−10k</button>
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="-1000">−1k</button>
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="-100">−100</button>
          <label class="pr-ed-score-box is-cpop">
            <input type="number" step="1" class="pr-ed-score-h-inp" id="pr-ed-cpop-score-inp" value="${hundreds}" />
            <small>00</small>
          </label>
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="100">+100</button>
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="1000">+1k</button>
          <button type="button" class="pr-ed-cpop-nbtn" data-ed-cpop-nudge="10000">+10k</button>
        </div>
        <div class="pr-ed-cpop-row pr-ed-cpop-meta">
          <input type="text" class="pr-input pr-input-sm pr-ed-cpop-name" id="pr-ed-cpop-name-inp" value="${esc(st.name)}" placeholder="플레이어 이름" />
          <label class="pr-ed-check" title="${hasOpen ? '오픈 후로로 리치 불가' : '리치 상태'}">
            <input type="checkbox" id="pr-ed-cpop-riichi" ${st.riichi ? 'checked' : ''} ${hasOpen ? 'disabled' : ''} />
            <span>리치</span>
          </label>
          <button type="button" class="pr-ed-cpop-nbtn pr-ed-autofill-one${diff !== 0 ? ' is-lit' : ''}" id="pr-ed-cpop-autofill" title="4가 점수 합계(${targetSum.toLocaleString()})에 맞춰 자동 보정">합계 보정</button>
        </div>
      </div>
    `;
  }

  private renderSelfRowHtml(): string {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const h = s.heroSeat;
    const hero = s.seats[h];
    const needBase = expectedConcealedCount(hero.melds.length);
    const needHandSlots = s.turn.kind === 'self_after_call' ? needBase + 1 : needBase;

    const activeEval = this.aiResults[this.aiFocusModelIdx] ?? this.aiResults[0] ?? null;
    const tileProbMap = new Map<string, { prob: number; isBest: boolean; isRiichi: boolean; dealIn?: number }>();
    if (activeEval && activeEval.response?.ok) {
      for (const [idx, c] of (activeEval.response.candidates || []).entries()) {
        const tc = actionBaseTile(c.action);
        if (!tc) continue;
        const p = Math.max(0, Math.min(1, Number(c.prob || 0)));
        const prev = tileProbMap.get(tc);
        if (!prev || p > prev.prob) {
          tileProbMap.set(tc, {
            prob: p,
            isBest: idx === 0,
            isRiichi: isRiichiAction(c.action),
            dealIn: c.deal_in,
          });
        }
      }
      if (activeEval.response.hand_deal_in) {
        for (const [k, v] of Object.entries(activeEval.response.hand_deal_in)) {
          const cur = tileProbMap.get(k);
          if (cur) cur.dealIn = v;
          else tileProbMap.set(k, { prob: 0, isBest: false, isRiichi: false, dealIn: v });
        }
      }
    }
    const hasAnyAi = Boolean(activeEval?.response?.ok);

    const lowHandSet = new Set<number>(
      (this.photoRef?.lowConfSlots ?? [])
        .filter((x) => x.area === 'hand' && x.tile === hero.hand[x.index])
        .map((x) => x.index),
    );
    const lowDrawn = Boolean(
      this.photoRef?.lowConfSlots.some(
        (x) => x.area === 'drawn' && x.tile === s.turn.drawnTile,
      ),
    );

    const renderSelfTile = (tc: string, slotIdx: number, isDrawn: boolean) => {
      const ai = tileProbMap.get(tc);
      const pct = ai ? Math.round(ai.prob * 100) : 0;
      const barH = ai ? Math.max(2, Math.round(ai.prob * 26)) : 0;
      const diPct = ai?.dealIn != null && ai.dealIn >= 0.01 ? Math.round(ai.dealIn * 100) : 0;
      const isLowConf = isDrawn ? lowDrawn : lowHandSet.has(slotIdx);
      return `
        <button type="button" class="rv-choice pr-ed-choice${isDrawn ? ' is-drawn' : ''}${ai?.isBest ? ' is-ai-best' : ''}${isLowConf ? ' is-low-conf' : ''}" data-ed-hand-slot="${isDrawn ? 'drawn' : slotIdx}" title="${esc(`${formatTileCodeZ(tc)}${isDrawn ? ' (쯔모패)' : ''}${isLowConf ? ' · 사진 인식 신뢰도 낮음(확인 권장)' : ''} · 클릭: 선택/교체 · 우클릭: 삭제 · 더블클릭: 버리기`)}">
          <span class="pr-ed-hand-x" data-ed-hand-del="${isDrawn ? 'drawn' : slotIdx}" title="이 패 삭제" aria-label="이 패 삭제">×</span>
          ${isLowConf ? `<span class="pr-ed-lowconf-q" title="사진 인식 신뢰도 65% 미만 · 원본 사진 확인 권장">?</span>` : ''}
          ${
            hasAnyAi
              ? `<span class="pr-ed-ai-bar-wrap">
                  ${pct >= 1 ? `<span class="pr-ed-ai-pct${ai?.isBest ? ' is-best' : ''}">${pct}%</span>` : ''}
                  <span class="pr-ed-ai-bar${ai?.isBest ? ' is-best' : ''}${ai?.isRiichi ? ' is-riichi' : ''}" style="height:${barH}px"></span>
                </span>`
              : ''
          }
          ${renderRvTile(tc, 'hd')}
          ${diPct >= 1 ? `<span class="pr-ed-di-tag${diPct >= 15 ? ' is-high' : ''}">${diPct}%</span>` : ''}
        </button>
      `;
    };

    const missingHandCnt = Math.max(0, needHandSlots - hero.hand.length);
    const missingSlotsHtml = Array.from({ length: missingHandCnt }, (_, i) => {
      return `<button type="button" class="pr-ed-self-plus is-need-spot" data-ed-self-add="hand" data-ed-missing-idx="${i}" title="손패 추가 (${missingHandCnt}장 부족)">?</button>`;
    }).join('');

    const selfMeldsHtml = hero.melds.map((m) => renderRvMeld(m, h, pnum, 'ml', false)).join('');

    return `
      <div class="rv-self-tiles">
        ${hero.hand.map((tc, i) => renderSelfTile(tc, i, false)).join('')}
        ${missingSlotsHtml}
        ${
          s.turn.kind === 'self_tsumo'
            ? s.turn.drawnTile
              ? renderSelfTile(s.turn.drawnTile, -1, true)
              : `<button type="button" class="pr-ed-self-plus is-drawn is-need-spot" data-ed-self-add="drawn" title="쯔모패 선택 (필요)">?</button>`
            : ''
        }
      </div>
      ${
        hero.melds.length > 0
          ? `<div class="rv-self-melds-col"><div class="rv-self-melds">${selfMeldsHtml}</div></div>`
          : ''
      }
    `;
  }

  private renderHeaderHtml(): string {
    const savedCnt = listSavedScenarios().length;
    const histRecCnt = listScenarioHistory().length;
    const totalRecCnt = savedCnt + histRecCnt;
    const prevUndoLbl = this.canUndo() ? this.history[this.historyIdx - 1]?.label || '' : '';
    const nextRedoLbl = this.canRedo() ? this.history[this.historyIdx + 1]?.label || '' : '';

    const histDropdown = this.historyMenuOpen
      ? `<div class="pr-ed-history-menu" role="menu" aria-label="편집 히스토리">
          <div class="pr-ed-hist-head">
            <strong>편집 히스토리 (${this.historyIdx}/${this.history.length - 1})</strong>
            <span class="pr-muted">클릭해 이동</span>
          </div>
          <div class="pr-ed-hist-list">
            ${[...this.history]
              .map((entry, idx) => ({ entry, idx }))
              .reverse()
              .map(({ entry, idx }) => {
                const isCur = idx === this.historyIdx;
                const isFut = idx > this.historyIdx;
                return `
                  <button type="button" class="pr-ed-hist-item${isCur ? ' is-cur' : ''}${isFut ? ' is-fut' : ''}" data-ed-hist-jump="${idx}">
                    <span class="pr-ed-hist-idx">${isCur ? '●' : `#${idx}`}</span>
                    <span class="pr-ed-hist-lbl">${esc(entry.label)}</span>
                    ${isCur ? '<span class="pr-ed-hist-tag">현재</span>' : isFut ? '<span class="pr-ed-hist-tag">앞으로</span>' : ''}
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>`
      : '';

    const canReturnViewer = Boolean(this.cb.canReturnToViewer?.());
    return `
      <div class="rv-head-left">
        <button type="button" class="pr-play-tog${canReturnViewer ? ' is-on' : ''}" id="pr-ed-back-lobby" title="${canReturnViewer ? '아까 보던 패보 복기 화면으로 돌아가기' : '국면 제작 로비로 돌아가기'}">${ICO.lobby}<span class="pr-ed-h-lbl">${canReturnViewer ? '복기 화면' : '로비'}</span></button>
        <button type="button" class="pr-play-tog${this.photoRef ? ' is-on' : ''}" id="pr-ed-open-photo" title="오프라인 사진에서 국면 자동 인식">${ICO.camera}<span class="pr-ed-h-lbl">사진</span></button>
        <button type="button" class="pr-play-tog" id="pr-ed-turn-plus" title="4가 버림패 1순 진행">+1순</button>
        <button type="button" class="pr-play-tog" id="pr-ed-turn-minus" title="4가 버림패 1순 되돌리기">-1순</button>
        <button type="button" class="pr-play-tog${this.revealOppHands ? ' is-on' : ''}" id="pr-ed-toggle-opp-reveal" title="상대 손패 공개/비공개 전환">${this.revealOppHands ? '손패 공개' : '손패 비공개'}</button>
      </div>
      <div class="rv-head-right">
        <div class="pr-ed-hist-wrap">
          <button type="button" class="pr-play-tog" id="pr-ed-undo" ${!this.canUndo() ? 'disabled' : ''} title="${esc(prevUndoLbl ? `뒤로가기: ${prevUndoLbl} (Ctrl+Z)` : '뒤로가기 (Ctrl+Z)')}">${ICO.undo}<span class="pr-ed-h-lbl">뒤로</span></button>
          <button type="button" class="pr-play-tog" id="pr-ed-redo" ${!this.canRedo() ? 'disabled' : ''} title="${esc(nextRedoLbl ? `앞으로가기: ${nextRedoLbl} (Ctrl+Y)` : '앞으로가기 (Ctrl+Y)')}">${ICO.redo}<span class="pr-ed-h-lbl">앞으로</span></button>
          <button type="button" class="pr-play-tog${this.historyMenuOpen ? ' is-on' : ''}" id="pr-ed-hist-btn" title="편집 히스토리 보기">${ICO.history}<span>${this.historyIdx}</span></button>
          ${histDropdown}
        </div>
        <button type="button" class="pr-play-tog" id="pr-ed-clear-all" title="손패·버림패·후로·도라·리치 등 전체 국면을 한꺼번에 비우기">${ICO.trash}<span class="pr-ed-h-lbl">전체 비우기</span></button>
        <button type="button" class="pr-play-tog" id="pr-ed-open-import" title="JSON / MJAI 불러오기">${ICO.upload}<span class="pr-ed-h-lbl">가져오기</span></button>
        <button type="button" class="pr-play-tog" id="pr-ed-open-presets" title="국면 제작 기록 및 저장 국면 관리">${ICO.save}<span class="pr-ed-h-lbl">기록·저장${totalRecCnt ? `(${totalRecCnt})` : ''}</span></button>
      </div>
    `;
  }

  private renderStageControlsHtml(): string {
    const s = this.snapshot;
    return `
      <div class="pr-ed-stage-seg" role="group" aria-label="입력 방식 전환">
        <button type="button" class="pr-ed-stage-sbtn${this.editMode === 'free' ? ' is-on' : ''}" data-ed-editmode="free">자유편집</button>
        <button type="button" class="pr-ed-stage-sbtn${this.editMode === 'playthrough' ? ' is-on' : ''}" data-ed-editmode="playthrough">순서대로 입력</button>
      </div>
      <div class="pr-ed-stage-seg" role="group" aria-label="인원 전환">
        <button type="button" class="pr-ed-stage-sbtn${s.mode === '4p' ? ' is-on' : ''}" data-ed-mode="4p">4인</button>
        <button type="button" class="pr-ed-stage-sbtn${s.mode === '3p' ? ' is-on' : ''}" data-ed-mode="3p">3인</button>
      </div>
      <div class="pr-ed-stage-seg" role="group" aria-label="대국 길이 전환">
        <button type="button" class="pr-ed-stage-sbtn${s.roundType === 2 ? ' is-on' : ''}" data-ed-stage-rt="2">동풍전</button>
        <button type="button" class="pr-ed-stage-sbtn${s.roundType === 3 ? ' is-on' : ''}" data-ed-stage-rt="3">반장전</button>
      </div>
    `;
  }

  private renderFootHtml(val: ReturnType<typeof validateScenario>): string {
    const s = this.snapshot;
    const targets = this.availableTargets();
    const errors = val.issues.filter((i) => i.severity === 'error');
    const hasAutoFixable = val.issues.some((i) => i.autoFixable);

    const displayIssues = errors.length > 0 ? errors : val.issues;
    const firstErr = displayIssues[0];
    const extraIssues = displayIssues.slice(1);
    if (val.ok) this.valBarExpanded = false;
    const isValOpen = !val.ok && this.valBarExpanded;
    const valBarHtml = val.ok
      ? `<div class="pr-ed-val-inline is-ok">✓ 올바른 국면입니다. AI 분석이 가능합니다.</div>`
      : `<div class="pr-ed-val-inline is-err is-expandable${isValOpen ? ' is-open' : ''}" id="pr-ed-val-bar">
          <div class="pr-ed-val-head">
            <button type="button" class="pr-ed-val-link" id="pr-ed-val-toggle-link" data-ed-fix-tab="${firstErr?.focusTab || 'hand'}" data-ed-fix-code="${firstErr?.code || ''}" ${firstErr?.focusSeat != null ? `data-ed-fix-seat="${firstErr.focusSeat}"` : ''} aria-expanded="${isValOpen ? 'true' : 'false'}" title="${isValOpen ? '클릭해 접기' : '클릭해 전체 설명 보기 · 위치로 이동'}">
              <span class="pr-ed-val-count">⚠ ${errors.length || displayIssues.length}건</span>
              <span class="pr-ed-val-msg">· ${esc(firstErr?.message || '확인 필요')}</span>
              ${extraIssues.length === 0 ? `<span class="pr-ed-val-chev" aria-hidden="true">${isValOpen ? '▴' : '▾'}</span>` : ''}
            </button>
            ${
              extraIssues.length > 0
                ? `<button type="button" class="pr-ed-val-more" id="pr-ed-val-more-btn" data-more-cnt="${extraIssues.length}" aria-expanded="${isValOpen ? 'true' : 'false'}" title="${isValOpen ? '오류 목록 접기' : `나머지 ${extraIssues.length}건 오류 더 보기`}">${isValOpen ? '접기 ▴' : `+${extraIssues.length} ···`}</button>`
                : ''
            }
            ${hasAutoFixable ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-autofix">${ICO.fix}<span>자동 보정</span></button>` : ''}
          </div>
          ${
            extraIssues.length > 0
              ? `<div class="pr-ed-val-drawer" aria-label="추가 국면 오류">
                  <div class="pr-ed-val-drawer-inner">
                    <div class="pr-ed-val-list">
                      ${extraIssues
                        .map(
                          (iss) => `<button type="button" class="pr-ed-val-chip" data-ed-fix-tab="${iss.focusTab || 'hand'}" data-ed-fix-code="${iss.code || ''}" ${iss.focusSeat != null ? `data-ed-fix-seat="${iss.focusSeat}"` : ''} title="클릭해 해당 위치로 이동">· ${esc(iss.message)}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                </div>`
              : ''
          }
        </div>`;

    const modelStripHtml = targets.length
      ? `<div class="pr-ed-model-strip" data-hscroll-key="ed-models">
          ${targets
            .map((t) => {
              const active = this.selectedTargetKeys.has(t.key);
              const mc = modelColorForVersion(t.modelVersion);
              return `<button type="button" class="pr-ed-mchip${active ? ' is-on' : ''}" data-ed-model-key="${esc(t.key)}" style="--mc:${mc}" aria-pressed="${active ? 'true' : 'false'}"><span class="pr-ed-mdot"></span><span>${esc(t.shortLabel)}</span></button>`;
            })
            .join('')}
        </div>`
      : `<div class="pr-ed-no-model"><span>${s.mode.toUpperCase()} 모델 없음</span><button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-goto-models">모델 추가</button></div>`;

    return `
      ${valBarHtml}
      <div class="pr-ed-foot-meta">
        ${modelStripHtml}
      </div>
      <div class="pr-ed-cta-row">
        <button type="button" class="pr-btn pr-btn-primary pr-ed-ico-btn" id="pr-ed-run-ai" ${!val.ok || this.aiRunning || this.selectedTargetKeys.size === 0 ? 'disabled' : ''}>
          ${this.aiRunning ? `${ICO.spin}<span>${esc(this.aiProgressText || '분석 중…')}</span>` : `${ICO.ai}<span>AI 분석${this.selectedTargetKeys.size > 1 ? ` (${this.selectedTargetKeys.size})` : ''}</span>`}
        </button>
        <button type="button" class="pr-btn pr-btn-accent pr-ed-ico-btn" id="pr-ed-play-on" ${!val.ok || targets.length === 0 ? 'disabled' : ''}>
          ${ICO.play}<span>이어 치기</span>
        </button>
      </div>
    `;
  }

  private renderModalsHtml(): string {
    let html = '';
    if (this.presetsModalOpen) {
      const savedList = listSavedScenarios();
      const historyList = listScenarioHistory();
      const draft = loadScenarioDraft();
      const defTitle = this.saveTitleDraft || defaultScenarioTitle(this.snapshot);
      const reasonLabels: Record<string, string> = {
        ai: 'AI 복기',
        play: '이어 치기',
        photo: '사진 인식',
        import: '가져오기',
        export: '내보내기',
        auto: '자동 기록',
      };
      html += `
        <div class="pr-modal-backdrop" id="pr-ed-modal-close-bg">
          <div class="pr-modal pr-ed-modal" role="dialog" aria-modal="true" aria-label="국면 제작 기록 및 저장 관리">
            <div class="pr-modal-head">
              <h3>국면 기록 · 저장 관리</h3>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-modal-x">✕</button>
            </div>
            <div class="pr-ed-draft-box">
              <div class="pr-ed-draft-info">
                <strong>자동 임시저장</strong>
                <span class="pr-muted" style="font-size:0.74rem">${draft ? `${defaultScenarioTitle(draft.snapshot)} · ${formatScenarioDateTime(draft.savedAt)} · 재접속 시 자동 복원` : '편집한 국면과 AI 복기 결과가 압축되어 자동으로 기록돼요.'}</span>
              </div>
              <div class="pr-ed-preset-acts">
                <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-draft-save-now">지금 저장</button>
                ${
                  draft
                    ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-draft-resume">불러오기</button>`
                    : ''
                }
              </div>
            </div>
            <div class="pr-ed-short-row" style="margin-bottom:10px;">
              <input type="text" id="pr-ed-preset-title" class="pr-input pr-input-sm" value="${esc(defTitle)}" placeholder="국면 제목 입력" />
              <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-preset-save">내 국면 저장</button>
            </div>
            <div class="pr-ed-modal-tabs" role="tablist">
              <button type="button" class="pr-ed-mtab${this.presetsModalTab === 'history' ? ' is-on' : ''}" data-ed-mtab="history" role="tab" aria-selected="${this.presetsModalTab === 'history' ? 'true' : 'false'}">제작 기록 (${historyList.length})</button>
              <button type="button" class="pr-ed-mtab${this.presetsModalTab === 'saved' ? ' is-on' : ''}" data-ed-mtab="saved" role="tab" aria-selected="${this.presetsModalTab === 'saved' ? 'true' : 'false'}">내 저장 국면 (${savedList.length})</button>
              ${
                this.presetsModalTab === 'history' && historyList.length > 0
                  ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-ed-histrec-clear" style="margin-left:auto;">기록 전체 삭제</button>`
                  : ''
              }
            </div>
            <div class="pr-ed-preset-list">
              ${
                this.presetsModalTab === 'history'
                  ? historyList.length
                    ? historyList
                        .map(
                          (hRec) => `
                      <div class="pr-ed-preset-item${hRec.aiSummary ? ' has-ai' : ''}">
                        <div style="min-width:0;">
                          <div class="pr-ed-lobby-item-top">
                            <span class="pr-ed-hist-reason${hRec.reason === 'ai' ? ' is-ai' : ''}">${esc(reasonLabels[hRec.reason] || '기록')}</span>
                            <strong>${esc(hRec.title)}</strong>
                            ${this.renderAiSummaryBadgesHtml(hRec.aiSummary, hRec.rawBytes, hRec.compressedBytes)}
                          </div>
                          <div class="pr-ed-hist-sum">${esc(hRec.summary)}</div>
                          <div class="pr-muted" style="font-size:0.71rem">${hRec.mode.toUpperCase()} · ${formatScenarioDateTime(hRec.savedAt)}</div>
                        </div>
                        <div class="pr-ed-preset-acts">
                          ${
                            hRec.aiSummary
                              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-ed-histrec-review="${esc(hRec.id)}">복기 보기</button>
                                 <button type="button" class="pr-btn pr-btn-sm" data-ed-histrec-load="${esc(hRec.id)}">편집</button>`
                              : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-ed-histrec-load="${esc(hRec.id)}">불러오기</button>`
                          }
                          <button type="button" class="pr-btn pr-btn-sm" data-ed-histrec-pin="${esc(hRec.id)}" title="내 저장 국면에 고정 저장">저장</button>
                          <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-ed-histrec-del="${esc(hRec.id)}">삭제</button>
                        </div>
                      </div>
                    `,
                        )
                        .join('')
                    : `<div class="pr-muted" style="text-align:center;padding:16px;">아직 제작 기록이 없어요. AI 분석이나 편집을 하면 자동으로 기록돼요.</div>`
                  : savedList.length
                    ? savedList
                        .map(
                          (p) => `
                      <div class="pr-ed-preset-item${p.aiSummary ? ' has-ai' : ''}">
                        <div style="min-width:0;">
                          <div class="pr-ed-lobby-item-top">
                            <strong>${esc(p.title)}</strong>
                            ${this.renderAiSummaryBadgesHtml(p.aiSummary, p.rawBytes, p.compressedBytes)}
                          </div>
                          ${p.summary ? `<div class="pr-ed-hist-sum">${esc(p.summary)}</div>` : ''}
                          <div class="pr-muted" style="font-size:0.74rem">${p.mode.toUpperCase()} · ${formatScenarioDateTime(p.savedAt)}</div>
                        </div>
                        <div class="pr-ed-preset-acts">
                          ${
                            p.aiSummary
                              ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-ed-preset-review="${esc(p.id)}">복기 보기</button>
                                 <button type="button" class="pr-btn pr-btn-sm" data-ed-preset-load="${esc(p.id)}">편집</button>`
                              : `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-ed-preset-load="${esc(p.id)}">불러오기</button>`
                          }
                          <button type="button" class="pr-btn pr-btn-sm" data-ed-preset-rename="${esc(p.id)}">이름</button>
                          <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-ed-preset-del="${esc(p.id)}">삭제</button>
                        </div>
                      </div>
                    `,
                        )
                        .join('')
                    : `<div class="pr-muted" style="text-align:center;padding:16px;">저장된 국면이 아직 없어요.</div>`
              }
            </div>
          </div>
        </div>
      `;
    }
    if (this.importModalOpen) {
      html += `
        <div class="pr-modal-backdrop" id="pr-ed-modal-close-bg">
          <div class="pr-modal pr-ed-modal" role="dialog" aria-modal="true" aria-label="천봉 JSON / MJAI 가져오기">
            <div class="pr-modal-head">
              <h3>천봉 JSON / MJAI에서 국면 가져오기</h3>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-modal-x">✕</button>
            </div>
            <textarea id="pr-ed-import-text" class="pr-input" rows="7" placeholder="천봉 JSON, tenhou.net/6/#json=... 주소 또는 MJAI JSONL을 붙여넣으세요.">${esc(this.importTextDraft)}</textarea>
            <div class="pr-ed-turn-helpers" style="margin-top:10px;justify-content:flex-end;">
              <button type="button" class="pr-btn pr-btn-sm" id="pr-ed-modal-x2">취소</button>
              <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-import-submit">불러오기</button>
            </div>
          </div>
        </div>
      `;
    }
    return html;
  }

  /**
   * Build the persistent DOM shell ONCE so subsequent interactions NEVER wipe the tree or flicker tiles!
   */
  private ensureShell(): void {
    if (!this.container || this.shellMounted) return;
    this.container.innerHTML = `
      <div class="pr-viewer-wrap pr-ed-room-wrap">
        <div class="rv-room pr-ed-room" id="pr-ed-room-el">
          <div id="pr-ed-photo-ref-host" class="pr-pref-host" hidden></div>
          <div class="rv-table-pane pr-ed-table-pane">
            <div class="rv-pane-head pr-ed-pane-head" id="pr-ed-head-slot"></div>
            <div class="rv-table-stage pr-ed-stage">
              <div id="pr-ed-stage-tag-slot"></div>
              <div id="pr-ed-center-pop-slot"></div>
              <div class="rv-board-outer pr-ed-board-outer" id="pr-ed-board-outer">
                <div class="rv-board" id="pr-ed-board-slot"></div>
              </div>
              <div class="rv-self-bar pr-ed-self-bar" id="pr-ed-self-bar">
                <div class="rv-hand-legend pr-ed-self-leg">
                  <div class="rv-hand-leg-group" id="pr-ed-self-leg-left"></div>
                  <input type="text" id="pr-ed-hand-short-live" class="pr-ed-self-short-inp" spellcheck="false" autocomplete="off" placeholder="속기: 234067m3456p067s" aria-label="내 손패 실시간 속기 입력" />
                  <span class="rv-hand-whatif-ctrl" id="pr-ed-self-leg-right"></span>
                </div>
                <div class="rv-self-row" id="pr-ed-self-row-slot"></div>
              </div>
            </div>
          </div>

          <aside class="rv-side-col pr-ed-dock" id="pr-ed-dock-el">
            <div class="pr-ed-mob-handle" id="pr-ed-mob-handle-slot"></div>
            <div class="pr-ed-dock-tabs" id="pr-ed-dock-tabs-slot" role="tablist" aria-label="편집 패널 전환"></div>
            <div class="pr-ed-dock-body">
              <div class="pr-ed-pos-pane" id="pr-ed-pos-pane">
                <div class="pr-ed-keypad" id="pr-ed-kp-host" role="group" aria-label="패 입력 키패드"></div>
                <div class="pr-ed-pos-right">
                  <div class="pr-ed-cursor-bar" id="pr-ed-cursor-slot"></div>
                  <div id="pr-ed-ctx-slot"></div>
                </div>
              </div>
              <div id="pr-ed-round-slot"></div>
              <div id="pr-ed-res-slot"></div>
            </div>
            <div class="pr-ed-stage-controls" id="pr-ed-stage-controls-slot"></div>
            <div class="pr-ed-dock-foot" id="pr-ed-foot-slot"></div>
          </aside>
        </div>
        <div id="pr-ed-modals-slot"></div>
        <div class="pr-ed-ftip" id="pr-ed-float-tip" role="tooltip" aria-hidden="true"></div>
      </div>
    `;
    this.shellMounted = true;
    this.attachBoardScalerOnce();
    this.bindPersistentShellEvents();
  }

  /**
   * Bind events ONCE on persistent containers (live shorthand input + delegated keypad clicks + lightweight custom tooltips).
   */
  private bindPersistentShellEvents(): void {
    const root = this.container;
    if (!root) return;

    // Lightweight site-native floating toast tooltip replacing browser default `title` tooltips
    const roomEl = root.querySelector<HTMLElement>('#pr-ed-room-el');
    const tipEl = root.querySelector<HTMLElement>('#pr-ed-float-tip');
    if (roomEl && tipEl) {
      let curTipTarget: HTMLElement | null = null;
      const hideTip = () => {
        curTipTarget = null;
        tipEl.classList.remove('is-show');
        tipEl.setAttribute('aria-hidden', 'true');
      };
      const showTipFor = (el: HTMLElement) => {
        const raw = el.getAttribute('title');
        if (raw) {
          el.setAttribute('data-ed-tip', raw);
          el.removeAttribute('title');
        }
        const txt = (el.getAttribute('data-ed-tip') || '').trim();
        if (!txt) {
          hideTip();
          return;
        }
        curTipTarget = el;
        tipEl.textContent = txt;
        tipEl.classList.add('is-show');
        tipEl.setAttribute('aria-hidden', 'false');

        const rect = el.getBoundingClientRect();
        const tipW = tipEl.offsetWidth || 160;
        const tipH = tipEl.offsetHeight || 26;
        const vw = window.innerWidth;
        const pad = 8;
        let left = rect.left + rect.width / 2 - tipW / 2;
        left = Math.max(pad, Math.min(vw - tipW - pad, left));
        let top = rect.top - tipH - 7;
        let flipped = false;
        if (top < pad) {
          top = rect.bottom + 7;
          flipped = true;
        }
        tipEl.style.left = `${Math.round(left)}px`;
        tipEl.style.top = `${Math.round(top)}px`;
        tipEl.classList.toggle('is-below', flipped);
      };

      roomEl.addEventListener('pointerover', (ev) => {
        if (ev.pointerType === 'touch') return;
        const hit = (ev.target as HTMLElement | null)?.closest<HTMLElement>('[title], [data-ed-tip]');
        if (!hit || !roomEl.contains(hit)) {
          if (curTipTarget) hideTip();
          return;
        }
        if (hit !== curTipTarget) showTipFor(hit);
      });
      roomEl.addEventListener('pointerout', (ev) => {
        if (!curTipTarget) return;
        const rel = ev.relatedTarget as HTMLElement | null;
        if (rel && curTipTarget.contains(rel)) return;
        const nextHit = rel?.closest<HTMLElement>('[title], [data-ed-tip]');
        if (nextHit && roomEl.contains(nextHit)) {
          showTipFor(nextHit);
        } else {
          hideTip();
        }
      });
      roomEl.addEventListener('pointerdown', hideTip, true);
      roomEl.addEventListener('scroll', hideTip, true);
    }

    // Live bidirectional shorthand input right above self hand — NEVER loses focus!
    const shortInp = root.querySelector<HTMLInputElement>('#pr-ed-hand-short-live');
    if (shortInp) {
      shortInp.addEventListener('input', () => {
        const parsed = parseShorthandTiles(shortInp.value, this.snapshot.mode);
        const hero = this.snapshot.seats[this.snapshot.heroSeat];
        const needBase = expectedConcealedCount(hero.melds.length);
        if (this.snapshot.turn.kind === 'self_tsumo') {
          if (parsed.tiles.length > needBase) {
            hero.hand = parsed.tiles.slice(0, needBase);
            this.snapshot.turn.drawnTile = parsed.tiles[needBase];
          } else {
            hero.hand = [...parsed.tiles];
            this.snapshot.turn.drawnTile = null;
          }
        } else {
          const cap = this.snapshot.turn.kind === 'self_after_call' ? needBase + 1 : needBase;
          hero.hand = parsed.tiles.slice(0, cap);
        }
        for (const t of parsed.tiles) evictUnpinnedOpponentTile(this.snapshot, t);
        this.clearAiResults();
        this.render();

        if (this.shorthandTimer !== null) window.clearTimeout(this.shorthandTimer);
        this.shorthandTimer = window.setTimeout(() => {
          this.shorthandTimer = null;
          this.recordHistory('내 손패 속기 편집');
          this.patchHeaderOnly();
        }, 450);
      });
      shortInp.addEventListener('blur', () => {
        if (this.shorthandTimer !== null) {
          window.clearTimeout(this.shorthandTimer);
          this.shorthandTimer = null;
          this.recordHistory('내 손패 속기 편집');
        }
        // Normalize sorted display when user finishes typing
        const hero = this.snapshot.seats[this.snapshot.heroSeat];
        hero.hand = sortMjaiTiles(hero.hand);
        this.render();
      });
    }

    // Delegated click handler on persistent keypad host (keypad DOM is NEVER rebuilt on clicks!)
    const kpHost = root.querySelector<HTMLElement>('#pr-ed-kp-host');
    kpHost?.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-ed-kp-tile]');
      if (!btn || btn.disabled) return;
      this.keypadFocusTile = null;
      this.handleKeypadTileClick(btn.dataset.edKpTile!);
    });
    // Power-user shortcut: right-click a keypad tile to immediately input as 쯔모기리 when adding river discards
    kpHost?.addEventListener('contextmenu', (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-ed-kp-tile]');
      if (!btn || btn.disabled) return;
      if (this.cursor.kind !== 'river_add' && !(this.editMode === 'playthrough' && this.cursor.kind === 'river_tile')) return;
      ev.preventDefault();
      const prevTsumo = this.riverInputTsumogiri;
      this.riverInputTsumogiri = true;
      this.handleKeypadTileClick(btn.dataset.edKpTile!);
      this.riverInputTsumogiri = prevTsumo;
    });

    // Touch/mouse draggable splitter on mobile dock handle for continuous board/dock height tuning!
    const mobHandle = root.querySelector<HTMLElement>('#pr-ed-mob-handle-slot');
    if (mobHandle) {
      let dragging = false;
      let startY = 0;
      let startPct = this.mobileBoardPct;
      let roomH = 560;
      let rafId = 0;
      const applyLivePct = (pct: number) => {
        const roomEl = this.container?.querySelector<HTMLElement>('#pr-ed-room-el');
        if (!roomEl) return;
        roomEl.style.setProperty('--ed-mob-board-h', `${pct.toFixed(1)}%`);
        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            this.updateBoardScale();
          });
        }
      };
      mobHandle.addEventListener('pointerdown', (ev) => {
        if ((ev.target as HTMLElement | null)?.closest('button')) return;
        const roomEl = this.container?.querySelector<HTMLElement>('#pr-ed-room-el');
        if (!roomEl) return;
        const rect = roomEl.getBoundingClientRect();
        if (rect.height < 200) return;
        dragging = true;
        startY = ev.clientY;
        roomH = rect.height;
        startPct =
          this.mobileDockState === 'collapsed'
            ? 84
            : this.mobileDockState === 'expanded'
              ? 30
              : this.mobileBoardPct;
        this.mobileDockState = 'balanced';
        roomEl.classList.remove('is-mob-collapsed', 'is-mob-expanded');
        roomEl.classList.add('is-mob-dragging');
        try {
          mobHandle.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        ev.preventDefault();
      });
      mobHandle.addEventListener('pointermove', (ev) => {
        if (!dragging) return;
        const dy = ev.clientY - startY;
        const nextPct = Math.max(24, Math.min(86, startPct + (dy / roomH) * 100));
        this.mobileBoardPct = nextPct;
        applyLivePct(nextPct);
      });
      const finishDrag = () => {
        if (!dragging) return;
        dragging = false;
        const roomEl = this.container?.querySelector<HTMLElement>('#pr-ed-room-el');
        roomEl?.classList.remove('is-mob-dragging');
        if (this.mobileBoardPct >= 84) {
          this.mobileDockState = 'collapsed';
          this.mobileBoardPct = 44;
        }
        this.render();
        requestAnimationFrame(() => this.updateBoardScale());
      };
      mobHandle.addEventListener('pointerup', finishDrag);
      mobHandle.addEventListener('pointercancel', finishDrag);
    }
  }

  /**
   * Build keypad DOM ONCE per (mode, akaEnabled, mobile/desktop grid) and patch remaining counts IN-PLACE (0 flicker!).
   * - Desktop (>899px): 4-row × 10-col full suit keypad
   * - Mobile (<=899px): Miai-style 6-row × 6/7-col portrait tile pad for huge, finger-friendly tiles side-by-side with controls
   */
  private syncPersistentKeypad(val: ReturnType<typeof validateScenario>): void {
    const kpHost = this.container?.querySelector<HTMLElement>('#pr-ed-kp-host');
    if (!kpHost) return;
    const mode = this.snapshot.mode;
    const isMobGrid = typeof window !== 'undefined' && window.innerWidth <= 899;
    const key = `${mode}|${this.snapshot.akaEnabled ? 1 : 0}|${isMobGrid ? 'm' : 'd'}`;
    if (this.prevSigs.keypadKey !== key) {
      this.prevSigs.keypadKey = key;
      const aka = this.snapshot.akaEnabled;
      const rows: string[][] = isMobGrid
        ? mode === '3p'
          ? [
              ['1m', '', '', '1p', '2p', '3p'],
              ['', '', '', '4p', '5p', '6p'],
              ['', '', '9m', '7p', '8p', '9p'],
              ['1s', '2s', '3s', '', ...(aka ? ['5pr', '5sr'] : ['', ''])],
              ['4s', '5s', '6s', 'P', 'F', 'C'],
              ['7s', '8s', '9s', 'E', 'S', 'W', 'N'],
            ]
          : [
              ['1m', '2m', '3m', '1p', '2p', '3p'],
              ['4m', '5m', '6m', '4p', '5p', '6p'],
              ['7m', '8m', '9m', '7p', '8p', '9p'],
              ['1s', '2s', '3s', ...(aka ? ['5mr', '5pr', '5sr'] : ['', '', ''])],
              ['4s', '5s', '6s', 'P', 'F', 'C'],
              ['7s', '8s', '9s', 'E', 'S', 'W', 'N'],
            ]
        : mode === '3p'
          ? [
              ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', ...(aka ? ['5pr'] : [])],
              ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', ...(aka ? ['5sr'] : [])],
              ['1m', '9m', 'E', 'S', 'W', 'N', 'P', 'F', 'C'],
            ]
          : [
              ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', ...(aka ? ['5mr'] : [])],
              ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', ...(aka ? ['5pr'] : [])],
              ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', ...(aka ? ['5sr'] : [])],
              ['E', 'S', 'W', 'N', 'P', 'F', 'C'],
            ];
      kpHost.classList.toggle('is-mob-miai', isMobGrid);
      kpHost.innerHTML =
        rows
          .map(
            (row) =>
              `<div class="pr-ed-kp-row">${row
                .map((tc) =>
                  tc
                    ? `<button type="button" class="pr-ed-kp-btn" data-ed-kp-tile="${esc(tc)}" aria-label="${esc(formatTileCodeZ(tc))}">${renderPalTile(tc, 'is-kp')}<span class="pr-ed-kp-rem">4</span></button>`
                    : `<span class="pr-ed-kp-spacer" aria-hidden="true"></span>`,
                )
                .join('')}</div>`,
          )
          .join('') + `<div class="pr-ed-kp-kbd-hint" id="pr-ed-kp-kbd-hint"></div>`;
    }

    const isFuroSelect = this.cursor.kind === 'meld_add';
    const discardSeat =
      this.editMode === 'playthrough' && (this.cursor.kind === 'river_add' || this.cursor.kind === 'river_tile')
        ? derivePlaythroughState(this.snapshot).activeSeat
        : this.cursor.kind === 'river_add'
          ? this.cursor.seat
          : null;
    const effRem =
      discardSeat !== null
        ? computeFuroAvailablePool(this.snapshot, discardSeat, val.remainingByTile)
        : val.remainingByTile;

    kpHost.querySelectorAll<HTMLButtonElement>('[data-ed-kp-tile]').forEach((btn) => {
      const tc = btn.dataset.edKpTile!;
      const rem = val.remainingByTile[tc] ?? 0;
      const avail = effRem[tc] ?? 0;
      const dis = !isFuroSelect && avail <= 0;
      const fromHandOnly = !isFuroSelect && rem <= 0 && avail > 0;
      const isSel = isFuroSelect && this.furoBaseTile === tc;
      btn.disabled = dis;
      btn.classList.toggle('is-zero', dis);
      btn.classList.toggle('is-sel', isSel);
      btn.title = fromHandOnly
        ? `${formatTileCodeZ(tc)} (손패 보유 · 버리기 가능)`
        : `${formatTileCodeZ(tc)} (남은 ${rem}장)`;
      const remEl = btn.querySelector<HTMLElement>('.pr-ed-kp-rem');
      if (remEl) {
        const lbl = fromHandOnly ? '손' : String(rem);
        if (remEl.textContent !== lbl) remEl.textContent = lbl;
        remEl.classList.toggle('is-hand', fromHandOnly);
      }
    });
    this.syncKeypadFocusVisual();
  }

  private syncKeypadFocusVisual(): void {
    const kpHost = this.container?.querySelector<HTMLElement>('#pr-ed-kp-host');
    if (!kpHost) return;
    let activeDisabled = false;
    kpHost.querySelectorAll<HTMLButtonElement>('[data-ed-kp-tile]').forEach((btn) => {
      const isFocus = this.keypadFocusTile !== null && btn.dataset.edKpTile === this.keypadFocusTile;
      btn.classList.toggle('is-kbd-focus', isFocus);
      if (isFocus && btn.disabled) activeDisabled = true;
    });
    const hintEl = kpHost.querySelector<HTMLElement>('#pr-ed-kp-kbd-hint');
    if (hintEl) {
      const lang = getSavedLang();
      if (this.keypadFocusTile) {
        const lbl = formatTileCodeZ(this.keypadFocusTile);
        hintEl.classList.add('is-active');
        const raw = activeDisabled
          ? `선택 ${lbl} · 남은 패 없음 · 다른 키로 이동`
          : `선택 ${lbl} · Space 또는 Enter로 입력 · Esc 해제`;
        hintEl.textContent = translateText(raw, lang);
      } else {
        hintEl.classList.remove('is-active');
        hintEl.textContent = translateText(
          '키보드 1~9 · 0 · m · s · p · z 순환 선택 · Space/Enter 입력',
          lang,
        );
      }
    }
  }

  /**
   * Toggle selection highlight classes IN-PLACE on board & self hand without rebuilding any tile DOM!
   */
  private syncSelectionClasses(): void {
    const root = this.container;
    if (!root) return;
    const c = this.cursor;

    root.querySelectorAll<HTMLElement>('[data-ed-rv-id]').forEach((el) => {
      const on = c.kind === 'river_tile' && Number(el.dataset.edRvSeat) === c.seat && el.dataset.edRvId === c.tileId;
      el.classList.toggle('is-ed-sel', on);
    });
    root.querySelectorAll<HTMLElement>('[data-ed-open-rvadd]').forEach((el) => {
      const on =
        (c.kind === 'river_add' && Number(el.dataset.edOpenRvadd) === c.seat) ||
        el.classList.contains('is-pt-active');
      el.classList.toggle('is-on', on);
      if (this.editMode !== 'playthrough') {
        el.textContent = on ? '?' : '+';
      }
    });
    root.querySelectorAll<HTMLElement>('[data-ed-meld-id]').forEach((el) => {
      const on = c.kind === 'meld_edit' && el.dataset.edMeldId === c.meldId;
      el.classList.toggle('is-ed-sel', on);
    });
    root.querySelectorAll<HTMLElement>('[data-ed-open-meldadd]').forEach((el) => {
      const on = c.kind === 'meld_add' && Number(el.dataset.edOpenMeldadd) === c.seat;
      el.classList.toggle('is-on', on);
      el.classList.toggle('active', on);
    });
    root.querySelectorAll<HTMLElement>('[data-ed-kita-seat]').forEach((el) => {
      const on = c.kind === 'kita' && Number(el.dataset.edKitaSeat) === c.seat;
      el.classList.toggle('is-ed-sel', on);
      el.classList.toggle('active', c.kind === 'kita');
    });
    root.querySelectorAll<HTMLElement>('[data-ed-open-opp]').forEach((el) => {
      const on = c.kind === 'opp_hand' && Number(el.dataset.edOpenOpp) === c.seat;
      el.classList.toggle('is-ed-sel', on);
    });
    root.querySelectorAll<HTMLElement>('[data-ed-open-dora]').forEach((el) => {
      el.classList.toggle('is-ed-sel', c.kind === 'dora');
    });
    root.querySelectorAll<HTMLElement>('[data-ed-hand-slot]').forEach((el) => {
      const v = el.dataset.edHandSlot!;
      const slotIdx = v === 'drawn' ? -1 : Number(v);
      const on = c.kind === 'hand' && c.slotIdx === slotIdx;
      el.classList.toggle('is-ed-sel', on);
    });
    root.querySelectorAll<HTMLElement>('[data-ed-self-add]').forEach((el) => {
      const target = el.dataset.edSelfAdd === 'drawn' ? 'drawn' : 'hand';
      const idx = el.dataset.edMissingIdx != null ? Number(el.dataset.edMissingIdx) : 0;
      const on =
        c.kind === 'hand' &&
        c.slotIdx === null &&
        c.target === target &&
        (target === 'drawn' || idx === 0);
      el.classList.toggle('is-on', on);
    });
  }

  private patchHeaderOnly(): void {
    const headSlot = this.container?.querySelector<HTMLElement>('#pr-ed-head-slot');
    if (!headSlot) return;
    const html = this.renderHeaderHtml();
    if (this.prevSigs.head !== html) {
      this.prevSigs.head = html;
      headSlot.innerHTML = html;
      translateDomTree(headSlot, getSavedLang());
      this.bindHeaderEvents(headSlot);
    }
  }

  private render(): void {
    if (!this.container) return;
    if (this.viewMode === 'lobby') {
      this.renderLobbyView();
      return;
    }
    this.ensureShell();
    const root = this.container;
    const prevScroll = captureHorizontalScrollMap(root);
    const val = validateScenario(this.snapshot);
    const pt = derivePlaythroughState(this.snapshot);

    // Sync Photo Reference Viewer alongside the board when an offline photo is active
    const refHost = root.querySelector<HTMLElement>('#pr-ed-photo-ref-host');
    if (refHost) {
      if (this.photoRef) {
        if (!this.photoRefHandle) {
          this.photoRefHandle = mountPhotoRefViewer(refHost, this.photoRef, {
            onReopenModal: () => this.openPhotoImport(),
            onClose: () => {
              if (hasAnyScenarioContent(this.snapshot)) {
                this.persistDraftNow();
              }
              this.clearPhotoRef();
              this.enterLobbyView();
            },
          });
        }
      } else if (this.photoRefHandle) {
        this.photoRefHandle.destroy();
        this.photoRefHandle = null;
      } else {
        refHost.hidden = true;
      }
    }

    // Sync mobile 3-state PIP/toast dock + custom drag height classes on room element
    const roomEl = root.querySelector<HTMLElement>('#pr-ed-room-el');
    if (roomEl) {
      roomEl.classList.toggle('is-mob-collapsed', this.mobileDockState === 'collapsed');
      roomEl.classList.toggle('is-mob-expanded', this.mobileDockState === 'expanded');
      roomEl.classList.toggle('is-playthrough', this.editMode === 'playthrough');
      roomEl.classList.toggle('has-photo-ref', Boolean(this.photoRef));
      roomEl.style.setProperty('--ed-mob-board-h', `${this.mobileBoardPct.toFixed(1)}%`);
    }

    // 1. Header zone
    this.patchHeaderOnly();

    // 2. Stage source tag / Auto-save draft resume banner
    const tagSlot = root.querySelector<HTMLElement>('#pr-ed-stage-tag-slot');
    let tagHtml = '';
    if (this.snapshot.sourceLabel) {
      tagHtml += `<div class="pr-ed-stage-tag"><span>${esc(this.snapshot.sourceLabel)}</span><button type="button" id="pr-ed-clear-src">×</button></div>`;
    } else if (this.resumeDraftBanner) {
      const tStr = new Date(this.resumeDraftBanner.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      tagHtml += `<div class="pr-ed-stage-tag is-draft"><span>임시저장 (${tStr})</span><button type="button" class="pr-ed-draft-go" id="pr-ed-resume-draft-btn">이어서 하기</button><button type="button" id="pr-ed-dismiss-draft" aria-label="닫기">×</button></div>`;
    }
    if (tagSlot && this.prevSigs.stageTag !== tagHtml) {
      this.prevSigs.stageTag = tagHtml;
      tagSlot.innerHTML = tagHtml;
      tagSlot.querySelector('#pr-ed-clear-src')?.addEventListener('click', () => {
        this.snapshot.sourceLabel = undefined;
        this.render();
      });
      tagSlot.querySelector('#pr-ed-resume-draft-btn')?.addEventListener('click', () => {
        if (this.resumeDraftBanner) this.resumeFromDraft(this.resumeDraftBanner);
      });
      tagSlot.querySelector('#pr-ed-dismiss-draft')?.addEventListener('click', () => {
        this.resumeDraftBanner = null;
        this.render();
      });
    }

    // 2.5 Upright Center Inline Popover (round / honba·kyotaku / score·riichi·name)
    const cpopSlot = root.querySelector<HTMLElement>('#pr-ed-center-pop-slot');
    const cpopHtml = this.renderCenterPopoverHtml();
    if (cpopSlot && this.prevSigs.centerPop !== cpopHtml) {
      this.prevSigs.centerPop = cpopHtml;
      cpopSlot.innerHTML = cpopHtml;
      this.bindCenterPopoverEvents(cpopSlot);
    }

    // 3. Board zone (ONLY patches when board content actually changes — 0 flicker on cursor clicks!)
    const boardSlot = root.querySelector<HTMLElement>('#pr-ed-board-slot');
    const boardHtml = this.renderBoardInnerHtml(val, pt);
    if (boardSlot && this.prevSigs.board !== boardHtml) {
      this.prevSigs.board = boardHtml;
      boardSlot.innerHTML = boardHtml;
      this.bindBoardEvents(boardSlot);
    }

    // 3.5 Bottom-left high-visibility stage toggles (자유편집/순서대로 입력 · 4인/3인 · 동풍/반장)
    const stageCtrlSlot = root.querySelector<HTMLElement>('#pr-ed-stage-controls-slot');
    const stageCtrlHtml = this.renderStageControlsHtml();
    if (stageCtrlSlot && this.prevSigs.stageControls !== stageCtrlHtml) {
      this.prevSigs.stageControls = stageCtrlHtml;
      stageCtrlSlot.innerHTML = stageCtrlHtml;
      this.bindStageControlsEvents(stageCtrlSlot);
    }

    // 4. Self hand legend + persistent live shorthand input sync + self hand row
    const s = this.snapshot;
    const h = s.heroSeat;
    const hero = s.seats[h];
    const needBase = expectedConcealedCount(hero.melds.length);
    const needHandSlots = s.turn.kind === 'self_after_call' ? needBase + 1 : needBase;

    const legLeft = root.querySelector<HTMLElement>('#pr-ed-self-leg-left');
    const missHand = Math.max(0, needHandSlots - hero.hand.length);
    const missDrawn = s.turn.kind === 'self_tsumo' && !s.turn.drawnTile;
    const needPillHtml =
      missHand > 0
        ? `<span class="pr-ed-need-pill" title="손패 ${missHand}장 부족">−${missHand}장</span>`
        : missDrawn
          ? `<span class="pr-ed-need-pill" title="쯔모패 필요">쯔모?</span>`
          : '';
    const legLeftHtml = `<strong>손패 ${hero.hand.length}/${needHandSlots}${s.turn.kind === 'self_tsumo' ? `+${s.turn.drawnTile ? '1' : '0'}` : ''}</strong>${needPillHtml}`;
    if (legLeft && this.prevSigs.selfLegLeft !== legLeftHtml) {
      this.prevSigs.selfLegLeft = legLeftHtml;
      legLeft.innerHTML = legLeftHtml;
    }

    const shortInp = root.querySelector<HTMLInputElement>('#pr-ed-hand-short-live');
    if (shortInp && document.activeElement !== shortInp) {
      const nextShort = this.currentHeroShorthand();
      if (shortInp.value !== nextShort) shortInp.value = nextShort;
    }

    const legRight = root.querySelector<HTMLElement>('#pr-ed-self-leg-right');
    const selectedHandTile =
      this.cursor.kind === 'hand' && this.cursor.slotIdx !== null
        ? this.cursor.slotIdx === -1
          ? s.turn.drawnTile
          : hero.hand[this.cursor.slotIdx] ?? null
        : null;
    const hasSelectedHandTile = Boolean(selectedHandTile);
    const selectedKakanPon =
      selectedHandTile && val.totalKans < 4
        ? hero.melds.find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(selectedHandTile)) ?? null
        : null;
    const selDiscardBtnLbl =
      hasSelectedHandTile && s.turn.drawnTile
        ? this.cursor.kind === 'hand' && this.cursor.slotIdx === -1
          ? '버리기 (쯔모)'
          : selectedHandTile === s.turn.drawnTile
            ? '버리기 (테다)'
            : '버리기'
        : '버리기';
    const legRightHtml = `
      ${hasSelectedHandTile ? `<button type="button" class="rv-whatif-btn active" id="pr-ed-btn-discard-sel" title="${esc(this.cursor.kind === 'hand' && this.cursor.slotIdx === -1 ? '쯔모패 버리기 (쯔모기리)' : '손패 버리기 (테다시)')}">${selDiscardBtnLbl}</button>` : ''}
      ${selectedKakanPon ? `<button type="button" class="rv-whatif-btn active" id="pr-ed-btn-kakan-sel" title="선택한 패로 기존 퐁을 가깡으로 업그레이드">가깡</button>` : ''}
      <button type="button" class="rv-whatif-btn" id="pr-ed-btn-sort-hand" title="내 손패 정렬">정렬</button>
      <button type="button" class="rv-whatif-btn${this.cursor.kind === 'hand' && this.cursor.slotIdx === null ? ' active' : ''}" id="pr-ed-btn-add-hand">+손패</button>
      <button type="button" class="rv-whatif-btn${this.cursor.kind === 'meld_add' && this.cursor.seat === h ? ' active' : ''}" data-ed-open-meldadd="${h}">+후로</button>
      ${s.mode === '3p' ? `<button type="button" class="rv-whatif-btn${this.cursor.kind === 'kita' ? ' active' : ''}" data-ed-kita-seat="${h}">北</button>` : ''}
      <button type="button" class="rv-whatif-btn${this.dockTab === 'round' ? ' active' : ''}" data-ed-open-score="${h}">국·점수</button>
    `;
    if (legRight && this.prevSigs.selfLegRight !== legRightHtml) {
      this.prevSigs.selfLegRight = legRightHtml;
      legRight.innerHTML = legRightHtml;
      this.bindQuickJumpButtons(legRight);
    }

    const selfRowSlot = root.querySelector<HTMLElement>('#pr-ed-self-row-slot');
    const selfRowHtml = this.renderSelfRowHtml();
    if (selfRowSlot && this.prevSigs.selfRow !== selfRowHtml) {
      this.prevSigs.selfRow = selfRowHtml;
      selfRowSlot.innerHTML = selfRowHtml;
      this.bindSelfRowEvents(selfRowSlot);
    }

    // 5. Mobile 3-state PIP / translucent glass toast handle
    const mobHandle = root.querySelector<HTMLElement>('#pr-ed-mob-handle-slot');
    const mobHandleHtml =
      this.mobileDockState === 'collapsed'
        ? `<div class="pr-ed-mob-toast-bar">
            <span class="pr-ed-mob-toast-lbl">${esc(this.renderCursorHeaderText(pt))}</span>
            <div class="pr-ed-chip-inline">
              <button type="button" class="pr-btn pr-btn-sm" data-ed-mob-state="balanced">▴ 편집 열기</button>
              <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-ed-mob-quick-ai" ${!val.ok || this.aiRunning || this.selectedTargetKeys.size === 0 ? 'disabled' : ''}>AI 분석</button>
            </div>
          </div>`
        : `<div class="pr-ed-mob-bar-inner" title="위아래로 드래그해 보드·패널 크기 자유 조정">
            <span class="pr-ed-mob-grip" aria-hidden="true"><span></span></span>
            <button type="button" class="pr-ed-mob-hbtn" data-ed-mob-state="collapsed">▾ 보드</button>
            <button type="button" class="pr-ed-mob-hbtn${this.mobileDockState === 'expanded' ? ' is-on' : ''}" data-ed-mob-state="${this.mobileDockState === 'expanded' ? 'balanced' : 'expanded'}">${this.mobileDockState === 'expanded' ? '균형' : '▴ 패널'}</button>
          </div>`;
    if (mobHandle && this.prevSigs.mobHandle !== mobHandleHtml) {
      this.prevSigs.mobHandle = mobHandleHtml;
      mobHandle.innerHTML = mobHandleHtml;
      mobHandle.querySelectorAll<HTMLButtonElement>('[data-ed-mob-state]').forEach((b) =>
        b.addEventListener('click', () => {
          this.mobileDockState = b.dataset.edMobState as MobileDockState;
          this.render();
          requestAnimationFrame(() => this.updateBoardScale());
        }),
      );
      mobHandle.querySelector('#pr-ed-mob-quick-ai')?.addEventListener('click', () => {
        this.mobileDockState = 'expanded';
        void this.runAiEvaluation();
      });
    }

    // 6. Dock tabs
    const okAiCount = this.aiResults.filter((r) => Boolean(r.response?.ok)).length;
    const dockTabsSlot = root.querySelector<HTMLElement>('#pr-ed-dock-tabs-slot');
    const dockTabsHtml = `
      <button type="button" class="pr-ed-dtab${this.dockTab === 'position' ? ' is-on' : ''}" data-ed-dock-tab="position" role="tab" aria-selected="${this.dockTab === 'position'}">국면</button>
      <button type="button" class="pr-ed-dtab${this.dockTab === 'round' ? ' is-on' : ''}" data-ed-dock-tab="round" role="tab" aria-selected="${this.dockTab === 'round'}">국·점수</button>
      <button type="button" class="pr-ed-dtab${this.dockTab === 'result' ? ' is-on' : ''}" data-ed-dock-tab="result" role="tab" aria-selected="${this.dockTab === 'result'}">분석·공유${okAiCount ? ` (${okAiCount})` : ''}</button>
    `;
    if (dockTabsSlot && this.prevSigs.dockTabs !== dockTabsHtml) {
      this.prevSigs.dockTabs = dockTabsHtml;
      dockTabsSlot.innerHTML = dockTabsHtml;
      dockTabsSlot.querySelectorAll<HTMLButtonElement>('[data-ed-dock-tab]').forEach((b) =>
        b.addEventListener('click', () => {
          this.dockTab = b.dataset.edDockTab as DockTab;
          if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
          this.historyMenuOpen = false;
          this.render();
        }),
      );
    }

    // 7. Toggle visible dock tab pane (position keypad stays mounted in DOM!)
    const dockEl = root.querySelector<HTMLElement>('#pr-ed-dock-el');
    dockEl?.classList.toggle('is-tab-pos', this.dockTab === 'position');
    const posPane = root.querySelector<HTMLElement>('#pr-ed-pos-pane');
    const roundSlot = root.querySelector<HTMLElement>('#pr-ed-round-slot');
    const resSlot = root.querySelector<HTMLElement>('#pr-ed-res-slot');
    if (posPane) {
      posPane.hidden = this.dockTab !== 'position';
      posPane.style.display = this.dockTab === 'position' ? '' : 'none';
    }
    if (roundSlot) {
      roundSlot.hidden = this.dockTab !== 'round';
      roundSlot.style.display = this.dockTab === 'round' ? '' : 'none';
    }
    if (resSlot) {
      resSlot.hidden = this.dockTab !== 'result';
      resSlot.style.display = this.dockTab === 'result' ? '' : 'none';
    }

    // 8. Position tab zones: cursor bar + persistent keypad + context box
    const cursorSlot = root.querySelector<HTMLElement>('#pr-ed-cursor-slot');
    const c = this.cursor;
    const cursorHtml = `
      <span class="pr-ed-cursor-lbl">${esc(this.renderCursorHeaderText(pt))}</span>
      <div class="pr-ed-cursor-jumps">
        <button type="button" class="pr-ed-mini-chip${c.kind === 'hand' ? ' is-on' : ''}" id="pr-ed-jump-hand">손패</button>
        ${this.editMode === 'playthrough' ? `<button type="button" class="pr-ed-mini-chip${c.kind === 'river_add' ? ' is-on' : ''}" id="pr-ed-jump-pt">현재차례</button>` : ''}
        <button type="button" class="pr-ed-mini-chip${c.kind === 'meld_add' || c.kind === 'meld_edit' ? ' is-on' : ''}" data-ed-open-meldadd="${h}">후로</button>
        <button type="button" class="pr-ed-mini-chip${c.kind === 'dora' ? ' is-on' : ''}" id="pr-ed-jump-dora">도라표시패</button>
        ${s.mode === '3p' ? `<button type="button" class="pr-ed-mini-chip${c.kind === 'kita' ? ' is-on' : ''}" data-ed-kita-seat="${h}">北</button>` : ''}
      </div>
    `;
    if (cursorSlot && this.prevSigs.cursorBar !== cursorHtml) {
      this.prevSigs.cursorBar = cursorHtml;
      cursorSlot.innerHTML = cursorHtml;
      cursorSlot.querySelector('#pr-ed-jump-hand')?.addEventListener('click', () => {
        this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
        this.render();
      });
      cursorSlot.querySelector('#pr-ed-jump-pt')?.addEventListener('click', () => {
        const curPt = derivePlaythroughState(this.snapshot);
        this.cursor = { kind: 'river_add', seat: curPt.activeSeat };
        this.render();
      });
      cursorSlot.querySelector('#pr-ed-jump-dora')?.addEventListener('click', () => {
        this.cursor = { kind: 'dora' };
        this.render();
      });
      this.bindQuickJumpButtons(cursorSlot);
    }

    this.syncPersistentKeypad(val);

    const ctxSlot = root.querySelector<HTMLElement>('#pr-ed-ctx-slot');
    const ctxHtml = this.renderContextPanelHtml(val, pt);
    if (ctxSlot && this.prevSigs.ctx !== ctxHtml) {
      this.prevSigs.ctx = ctxHtml;
      ctxSlot.innerHTML = ctxHtml;
      this.bindContextEvents(ctxSlot, val, pt);
    }

    // 9. Round tab
    if (this.dockTab === 'round' && roundSlot) {
      const roundHtml = this.renderDockRoundHtml(val);
      if (this.prevSigs.round !== roundHtml) {
        this.prevSigs.round = roundHtml;
        roundSlot.innerHTML = roundHtml;
        this.bindRoundTabEvents(roundSlot);
      }
      if (this.scoreFocusSeat != null) {
        const scInp = roundSlot.querySelector<HTMLInputElement>(`#pr-ed-sc-inp-${this.scoreFocusSeat}`);
        this.scoreFocusSeat = null;
        if (scInp) {
          scInp.focus();
          scInp.select();
        }
      }
    }

    // 10. Result & Export tab
    if (this.dockTab === 'result' && resSlot) {
      const resHtml = this.renderDockResultHtml(val);
      if (this.prevSigs.result !== resHtml) {
        this.prevSigs.result = resHtml;
        resSlot.innerHTML = resHtml;
        this.bindResultTabEvents(resSlot);
      }
    }

    // 11. Pinned bottom footer
    const footSlot = root.querySelector<HTMLElement>('#pr-ed-foot-slot');
    const footHtml = this.renderFootHtml(val);
    if (footSlot && this.prevSigs.foot !== footHtml) {
      this.prevSigs.foot = footHtml;
      footSlot.innerHTML = footHtml;
      this.bindFooterEvents(footSlot);
    }

    // 12. Modals
    const modalsSlot = root.querySelector<HTMLElement>('#pr-ed-modals-slot');
    const modalsHtml = this.renderModalsHtml();
    if (modalsSlot && this.prevSigs.modals !== modalsHtml) {
      this.prevSigs.modals = modalsHtml;
      modalsSlot.innerHTML = modalsHtml;
      this.bindModalEvents(modalsSlot);
    }

    // Apply in-place selection highlights & scale update
    this.syncSelectionClasses();
    this.updateBoardScale();
    restoreHorizontalScrollMap(root, prevScroll);
    alignHorizontalScrollContainer(root.querySelector<HTMLElement>('.pr-ed-model-strip'), { pad: 10 });
    translateDomTree(this.container, getSavedLang());
  }

  private handleKeypadTileClick(tc: string): void {
    const c = this.cursor;
    if (c.kind === 'meld_add') {
      this.furoBaseTile = tc;
      this.pendingChiRiver = null;
      this.render();
      return;
    }

    if (c.kind === 'dora') {
      if (this.snapshot.doraIndicators.length >= 5) {
        this.cb.showToast('도라표시패는 최대 5장입니다.');
        return;
      }
      this.mutate((sn) => {
        sn.doraIndicators.push(tc);
        evictUnpinnedOpponentTile(sn, tc);
      }, `도라표시패 추가 (${tc})`);
      return;
    }

    if (c.kind === 'opp_hand') {
      const seat = c.seat;
      const need = expectedConcealedCount(this.snapshot.seats[seat].melds.length);
      if (this.snapshot.seats[seat].hand.length >= need) {
        this.cb.showToast(`${this.seatShortTitle(seat)} 손패는 최대 ${need}장입니다.`);
        return;
      }
      this.revealOppHands = true;
      this.mutate((sn) => {
        sn.seats[seat].hand = sortMjaiTiles([...sn.seats[seat].hand, tc]);
        sn.seats[seat].handPinned = true;
      }, `${this.seatShortTitle(seat)} 상대 손패 추가 (${tc})`);
      return;
    }

    // Playthrough turn-by-turn discard!
    if (this.editMode === 'playthrough' && (c.kind === 'river_add' || c.kind === 'river_tile')) {
      const pt = derivePlaythroughState(this.snapshot);
      const seat = pt.activeSeat;
      const useRiichi = this.riverInputRiichi;
      const useTsumo = this.riverInputTsumogiri;
      if (useRiichi) {
        this.riverInputRiichi = false;
        this.riverInputTsumogiri = true;
      }
      this.mutate(
        (sn) => {
          const nextPt = stepPlaythroughDiscard(sn, pt, tc, { tsumogiri: useTsumo, riichi: useRiichi });
          this.cursor = { kind: 'river_add', seat: nextPt.activeSeat };
        },
        `실전 타패 · ${this.seatShortTitle(seat)} (${tc})`,
      );
      return;
    }

    if (c.kind === 'river_tile') {
      const st = this.snapshot.seats[c.seat];
      const idx = st.river.findIndex((r) => r.id === c.tileId);
      if (idx < 0) return;
      const prev = st.river[idx].tile;
      this.mutate((sn) => {
        sn.seats[c.seat].river[idx].tile = tc;
        sn.seats[c.seat].river[idx].unknown = false;
        evictUnpinnedOpponentTile(sn, tc);
      }, `${this.seatShortTitle(c.seat)} 버림패 교체 (${prev}→${tc})`);
      return;
    }

    if (c.kind === 'river_add') {
      const seat = c.seat;
      this.mutate((sn) => {
        const st = sn.seats[seat];
        const alreadyR = st.riichi && st.river.some((r) => r.riichi);
        const makeR = !alreadyR && this.riverInputRiichi && !st.melds.some((m) => isOpenMeld(m));
        if (makeR) {
          setSeatRiichiWithStick(sn, seat, true);
          this.riverInputRiichi = false;
          this.riverInputTsumogiri = true;
        }
        let resolvedTsumo = alreadyR ? true : this.riverInputTsumogiri;
        // When discarding into hero's (or pinned opponent's) river, remove the tile from hand/drawnTile and resolve exact 쯔테!
        if (seat === sn.heroSeat) {
          resolvedTsumo = resolveHeroDiscardFromHand(sn, tc, {
            wantTsumogiri: this.riverInputTsumogiri,
            alreadyRiichi: alreadyR,
          });
        } else if (st.handPinned) {
          const hi = st.hand.indexOf(tc);
          if (hi >= 0) st.hand.splice(hi, 1);
        }
        st.river.push({
          id: nextScenarioId('rv'),
          tile: tc,
          tsumogiri: resolvedTsumo,
          riichi: makeR,
        });
        evictUnpinnedOpponentTile(sn, tc);
      }, `${this.seatShortTitle(seat)} 버림패 추가 (${formatTileCodeZ(tc)})`);
      return;
    }

    // Default: 'hand'
    const hero = this.snapshot.seats[this.snapshot.heroSeat];
    const needBase = expectedConcealedCount(hero.melds.length);
    if (c.kind === 'hand' && c.slotIdx !== null) {
      const prev = c.slotIdx === -1 ? this.snapshot.turn.drawnTile : hero.hand[c.slotIdx];
      this.mutate(
        (sn) => {
          const hSeat = sn.seats[sn.heroSeat];
          if (c.slotIdx === -1) {
            sn.turn.drawnTile = tc;
          } else if (hSeat.hand[c.slotIdx!] !== undefined) {
            hSeat.hand[c.slotIdx!] = tc;
            hSeat.hand = sortMjaiTiles(hSeat.hand);
          }
          evictUnpinnedOpponentTile(sn, tc);
        },
        c.slotIdx === -1 ? `쯔모패 교체 (${prev || '?'}→${tc})` : `내 손패 교체 (${prev || '?'}→${tc})`,
        false,
      );
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      this.render();
      return;
    }

    if (this.snapshot.turn.kind === 'self_tsumo') {
      const targetDrawn = (c.kind === 'hand' && c.target === 'drawn') || hero.hand.length >= needBase;
      if (targetDrawn) {
        this.mutate(
          (sn) => {
            sn.turn.drawnTile = tc;
            evictUnpinnedOpponentTile(sn, tc);
          },
          `내 쯔모패 설정 (${tc})`,
          false,
        );
        if (this.editMode === 'playthrough') {
          const pt = derivePlaythroughState(this.snapshot);
          this.cursor = { kind: 'river_add', seat: pt.activeSeat };
        } else {
          this.cursor = { kind: 'hand', slotIdx: -1, target: 'drawn' };
        }
        this.render();
        return;
      }
      this.mutate(
        (sn) => {
          const hSeat = sn.seats[sn.heroSeat];
          hSeat.hand = sortMjaiTiles([...hSeat.hand, tc]);
          evictUnpinnedOpponentTile(sn, tc);
        },
        `내 손패 추가 (${tc})`,
        false,
      );
      const nextHandLen = this.snapshot.seats[this.snapshot.heroSeat].hand.length;
      if (nextHandLen >= needBase && !this.snapshot.turn.drawnTile) {
        this.cursor = { kind: 'hand', slotIdx: null, target: 'drawn' };
      } else {
        this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      }
      this.render();
      return;
    }

    const cap = this.snapshot.turn.kind === 'self_after_call' ? needBase + 1 : needBase;
    if (hero.hand.length >= cap) {
      this.cb.showToast(`손패는 최대 ${cap}장입니다. 바꿀 패를 먼저 클릭하세요.`);
      return;
    }
    this.mutate((sn) => {
      sn.seats[sn.heroSeat].hand = sortMjaiTiles([...sn.seats[sn.heroSeat].hand, tc]);
      evictUnpinnedOpponentTile(sn, tc);
    }, `내 손패 추가 (${tc})`);
  }

  private buildFuroOptsForSeat(
    seat: number,
    action: FuroLeverAction,
    baseRemaining: Record<string, number>,
  ): Record<FuroDir, FuroDirOption | null> {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const repMeld =
      this.replacingMeld && this.replacingMeld.seat === seat
        ? s.seats[seat]?.melds.find((x) => x.id === this.replacingMeld!.meldId) ?? null
        : null;
    const adjustedRem: Record<string, number> = { ...baseRemaining };
    if (repMeld) {
      for (const tc of repMeld.tiles) {
        adjustedRem[tc] = (adjustedRem[tc] ?? 0) + 1;
      }
    }
    const selfPool = computeFuroAvailablePool(s, seat, adjustedRem);
    const remainingByFromSeat: Partial<Record<number, Record<string, number>>> = {};
    for (let from = 0; from < pnum; from++) {
      if (from === seat) continue;
      remainingByFromSeat[from] = computeFuroAvailablePool(s, seat, adjustedRem, {
        fromSeat: from,
        calledTile: this.furoBaseTile,
      });
    }
    const existingMelds = repMeld
      ? s.seats[seat].melds.filter((x) => x.id !== repMeld.id)
      : s.seats[seat].melds;
    return buildFuroDirectionOptions({
      action,
      baseTile: this.furoBaseTile,
      mode: s.mode,
      akaEnabled: s.akaEnabled,
      useRed: this.furoUseRed,
      ownerSeat: seat,
      existingMelds,
      remainingByTile: selfPool,
      remainingByFromSeat,
    });
  }

  /**
   * Allocate `needConsumed` tiles matching `calledTile` for Pon/Daiminkan,
   * pulling from `caller`'s own hand first and then remaining wall pool.
   */
  private allocateConsumedForCall(
    caller: number,
    calledTile: string,
    needConsumed: number,
    baseRemaining: Record<string, number>,
  ): string[] | null {
    const base = baseTileCode(calledTile);
    const redCode = base === '5m' || base === '5p' || base === '5s' ? `${base}r` : '';
    const cons: string[] = [];
    const st = this.snapshot.seats[caller];
    const handAvail: string[] = [];
    if (st && (caller === this.snapshot.heroSeat || st.handPinned)) {
      for (const t of st.hand) {
        if (baseTileCode(t) === base) handAvail.push(t);
      }
      if (
        caller === this.snapshot.heroSeat &&
        this.snapshot.turn.kind === 'self_tsumo' &&
        this.snapshot.turn.drawnTile &&
        baseTileCode(this.snapshot.turn.drawnTile) === base
      ) {
        handAvail.push(this.snapshot.turn.drawnTile);
      }
    }
    // 1. Prefer tiles already in caller's own hand
    for (const ht of handAvail) {
      if (cons.length >= needConsumed) break;
      cons.push(ht);
    }
    // 2. Top up remaining needed copies from unseen wall
    let plainRem = baseRemaining[base] ?? 0;
    let redRem = redCode ? baseRemaining[redCode] ?? 0 : 0;
    while (cons.length < needConsumed) {
      if (plainRem > 0) {
        cons.push(base);
        plainRem--;
      } else if (redCode && redRem > 0) {
        cons.push(redCode);
        redRem--;
      } else {
        return null;
      }
    }
    return cons;
  }

  private upgradePonToKakan(seat: number, meldId: string, preferredTile?: string): void {
    const val = validateScenario(this.snapshot);
    if (val.totalKans >= 4) {
      this.cb.showToast('한 국 최대 4깡까지 가능합니다.');
      return;
    }
    const stNow = this.snapshot.seats[seat];
    const pmNow = stNow?.melds.find((x) => x.id === meldId && x.type === 'pon');
    if (!pmNow) return;
    const base = baseTileCode(pmNow.tiles[0]);
    const red = base === '5m' || base === '5p' || base === '5s' ? `${base}r` : '';

    // Pick 4th tile: explicit preferredTile -> hero drawnTile -> caller hand -> unseen wall
    let added: string | null = null;
    if (preferredTile && baseTileCode(preferredTile) === base) {
      added = preferredTile;
    } else if (
      seat === this.snapshot.heroSeat &&
      this.snapshot.turn.kind === 'self_tsumo' &&
      this.snapshot.turn.drawnTile &&
      baseTileCode(this.snapshot.turn.drawnTile) === base
    ) {
      added = this.snapshot.turn.drawnTile;
    } else if (seat === this.snapshot.heroSeat || stNow.handPinned) {
      added = stNow.hand.find((t) => baseTileCode(t) === base) ?? null;
    }
    if (!added) {
      if ((val.remainingByTile[base] ?? 0) > 0) added = base;
      else if (red && (val.remainingByTile[red] ?? 0) > 0) added = red;
    }
    if (!added) {
      this.cb.showToast('가깡할 4번째 패가 없습니다.');
      return;
    }

    const chosenAdded = added;
    this.mutate((s) => {
      const st = s.seats[seat];
      const pm = st.melds.find((x) => x.id === meldId);
      if (!pm || pm.type !== 'pon') return;
      pm.type = 'kakan';
      pm.addedTile = chosenAdded;
      pm.tiles = sortMjaiTiles([...pm.tiles, chosenAdded]);
      if (seat === s.heroSeat && s.turn.drawnTile && (s.turn.drawnTile === chosenAdded || baseTileCode(s.turn.drawnTile) === base)) {
        s.turn.drawnTile = null;
      } else {
        const hi = st.hand.findIndex((t) => t === chosenAdded || baseTileCode(t) === base);
        if (hi >= 0) {
          st.hand.splice(hi, 1);
          if (seat === s.heroSeat && s.turn.drawnTile) {
            st.hand = sortMjaiTiles([...st.hand, s.turn.drawnTile]);
            s.turn.drawnTile = null;
          }
        }
      }
      evictUnpinnedOpponentTile(s, chosenAdded);
    }, `${this.seatShortTitle(seat)} 가깡 (${formatTileCodeZ(chosenAdded)})`);
  }

  private commitFuroOption(seat: number, opt: FuroDirOption): void {
    if (opt.disabled) return;
    if (opt.meldType === 'kakan' && opt.upgradePonId) {
      const pmPrev = this.snapshot.seats[seat]?.melds.find((x) => x.id === opt.upgradePonId);
      const added = pmPrev
        ? opt.tiles.find((t) => !pmPrev.tiles.includes(t)) || opt.tiles[opt.tiles.length - 1]
        : opt.tiles[opt.tiles.length - 1];
      this.upgradePonToKakan(seat, opt.upgradePonId, added);
      this.furoTapAction = null;
      this.pendingChiRiver = null;
      if (this.editMode === 'playthrough') {
        this.cursor = { kind: 'river_add', seat };
      }
      this.render();
      return;
    }

    const explicitRiverId =
      opt.meldType === 'chi' &&
      this.pendingChiRiver &&
      this.pendingChiRiver.fromSeat === opt.fromSeat &&
      baseTileCode(this.pendingChiRiver.tile) === baseTileCode(opt.called)
        ? this.pendingChiRiver.riverTileId
        : undefined;

    const replaceId =
      this.replacingMeld && this.replacingMeld.seat === seat ? this.replacingMeld.meldId : undefined;
    const createdId = this.commitNewMeld(
      seat,
      opt.meldType,
      opt.tiles,
      opt.called,
      opt.consumed,
      opt.fromSeat,
      explicitRiverId,
      replaceId,
    );
    this.furoTapAction = null;
    this.pendingChiRiver = null;
    this.replacingMeld = null;
    if (replaceId && createdId) {
      this.cursor = { kind: 'meld_edit', seat, meldId: createdId };
      this.render();
    } else if (this.editMode === 'playthrough') {
      this.cursor = { kind: 'river_add', seat };
      this.render();
    }
  }

  private commitNewMeld(
    seat: number,
    type: MeldType,
    tiles: string[],
    called: string,
    consumed: string[],
    explicitFromSeat?: number,
    explicitRiverTileId?: string,
    replaceMeldId?: string,
  ): string {
    const pnum = pnumForMode(this.snapshot.mode);
    const fromSeat =
      type === 'ankan'
        ? undefined
        : explicitFromSeat != null
          ? explicitFromSeat
          : (seat + pnum - 1) % pnum;
    const kindKo = { chi: '치', pon: '퐁', daiminkan: '대명깡', ankan: '암깡', kakan: '가깡' }[type];
    const meldId = nextScenarioId('ml');

    this.mutate((s) => {
      const st = s.seats[seat];
      const replaceIdx = replaceMeldId ? st.melds.findIndex((x) => x.id === replaceMeldId) : -1;
      if (replaceIdx >= 0 && replaceMeldId) {
        // Unlink previous meld's river tile before inserting replacement
        for (let k = 0; k < pnum; k++) {
          for (const r of s.seats[k].river) {
            if (r.calledByMeldId === replaceMeldId) {
              r.calledByMeldId = null;
              r.calledBySeat = null;
            }
          }
        }
      }

      if (type !== 'ankan') setSeatRiichiWithStick(s, seat, false);
      let riverTileId = explicitRiverTileId;

      if (type !== 'ankan' && fromSeat != null) {
        const fromRiver = s.seats[fromSeat].river;
        if (riverTileId) {
          const found = fromRiver.find((r) => r.id === riverTileId);
          if (found) {
            found.calledByMeldId = meldId;
            found.calledBySeat = seat;
          }
        } else {
          const reuse = [...fromRiver].reverse().find((r) => !r.calledByMeldId && baseTileCode(r.tile) === baseTileCode(called));
          if (reuse) {
            reuse.calledByMeldId = meldId;
            reuse.calledBySeat = seat;
            riverTileId = reuse.id;
          } else {
            riverTileId = nextScenarioId('rv');
            fromRiver.push({
              id: riverTileId,
              tile: called,
              tsumogiri: false,
              riichi: false,
              calledByMeldId: meldId,
              calledBySeat: seat,
            });
          }
        }
      }

      // Only consume tiles from caller hand when adding a brand-new meld (not replacing an existing meld in place!)
      if (replaceIdx < 0) {
        const toRemove = type === 'ankan' ? [...tiles] : [...consumed];
        for (const ct of toRemove) {
          let idx = st.hand.indexOf(ct);
          if (idx < 0) idx = st.hand.findIndex((t) => baseTileCode(t) === baseTileCode(ct));
          if (idx >= 0) {
            st.hand.splice(idx, 1);
          } else if (
            seat === s.heroSeat &&
            s.turn.kind === 'self_tsumo' &&
            s.turn.drawnTile &&
            (s.turn.drawnTile === ct || baseTileCode(s.turn.drawnTile) === baseTileCode(ct))
          ) {
            s.turn.drawnTile = null;
          }
        }
      }

      const nextMeld: ScenarioMeld = {
        id: meldId,
        type,
        tiles: sortMjaiTiles(tiles),
        called: type === 'ankan' ? undefined : called,
        consumed,
        fromSeat,
        riverTileId,
        addedTile: type === 'kakan' ? tiles[tiles.length - 1] : undefined,
      };
      if (replaceIdx >= 0) {
        st.melds.splice(replaceIdx, 1, nextMeld);
      } else {
        st.melds.push(nextMeld);
      }

      autoSyncHeroTurnKind(s);

      const needBase = expectedConcealedCount(st.melds.length);
      const maxH = seat === s.heroSeat && s.turn.kind === 'self_after_call' ? needBase + 1 : needBase;
      if (st.hand.length > maxH) st.hand = st.hand.slice(0, maxH);
      for (const t of tiles) evictUnpinnedOpponentTile(s, t);
    }, `${this.seatShortTitle(seat)} ${kindKo} ${replaceMeldId ? '변경' : '추가'} (${formatTileCodeZ(called || tiles[0])})`);
    return meldId;
  }

  private removeMeldById(seat: number, meldId: string): void {
    const m = this.snapshot.seats[seat]?.melds.find((x) => x.id === meldId);
    const kindKo = m ? { chi: '치', pon: '퐁', daiminkan: '대명깡', ankan: '암깡', kakan: '가깡' }[m.type] : '후로';
    this.mutate((s) => {
      const pnum = pnumForMode(s.mode);
      const st = s.seats[seat];
      const idx = st.melds.findIndex((x) => x.id === meldId);
      if (idx < 0) return;
      st.melds.splice(idx, 1);
      for (let k = 0; k < pnum; k++) {
        for (const r of s.seats[k].river) {
          if (r.calledByMeldId === meldId) {
            r.calledByMeldId = null;
            r.calledBySeat = null;
          }
        }
      }
    }, `${this.seatShortTitle(seat)} ${kindKo} 삭제`);
  }

  private changeMeldFromSeat(seat: number, meldId: string, newFromSeat: number): void {
    this.mutate((s) => {
      const st = s.seats[seat];
      const m = st.melds.find((x) => x.id === meldId);
      if (!m || m.type === 'ankan' || m.fromSeat === newFromSeat || newFromSeat === seat) return;
      let movedTile = m.called || m.tiles[0];
      if (m.fromSeat != null && m.riverTileId) {
        const oldRiver = s.seats[m.fromSeat].river;
        const oldIdx = oldRiver.findIndex((r) => r.id === m.riverTileId);
        if (oldIdx >= 0) {
          movedTile = oldRiver[oldIdx].tile;
          oldRiver.splice(oldIdx, 1);
        }
      }
      const newRiver = s.seats[newFromSeat].river;
      const reuse = [...newRiver].reverse().find((r) => !r.calledByMeldId && r.tile === movedTile);
      if (reuse) {
        reuse.calledByMeldId = m.id;
        reuse.calledBySeat = seat;
        m.riverTileId = reuse.id;
      } else {
        const rid = nextScenarioId('rv');
        newRiver.push({
          id: rid,
          tile: movedTile,
          tsumogiri: false,
          riichi: false,
          calledByMeldId: m.id,
          calledBySeat: seat,
        });
        m.riverTileId = rid;
      }
      m.fromSeat = newFromSeat;
    }, `${this.seatShortTitle(seat)} 후로 대상 변경`);
  }

  private async runAiEvaluation(): Promise<void> {
    const val = validateScenario(this.snapshot);
    if (!val.ok) {
      this.cb.showToast(val.issues[0]?.message || '국면 오류를 먼저 해결해 주세요.');
      return;
    }
    const targets = this.availableTargets().filter((t) => this.selectedTargetKeys.has(t.key));
    if (!targets.length) {
      this.cb.showToast('분석할 로컬 AI 모델을 선택해 주세요.');
      return;
    }
    this.aiRunning = true;
    this.aiProgressText = `0/${targets.length} 분석 중…`;
    this.aiResults = [];
    this.dockTab = 'result';
    if (this.mobileDockState === 'collapsed') this.mobileDockState = 'expanded';
    this.render();

    try {
      this.recordCurrentScenario('ai', this.snapshot.sourceLabel);
      this.persistDraftNow();
      const synth = synthesizeScenarioEvents(this.snapshot, {
        sourceEvents: this.sourceEvents ?? undefined,
      });
      this.aiSynth = synth;
      const results = await evaluateScenarioWithModels({
        snapshot: this.snapshot,
        synth,
        targets,
        onModelDone: (item, done, total) => {
          this.aiResults = [...this.aiResults, item];
          this.aiProgressText = `${done}/${total} 완료 · ${item.target.shortLabel}`;
          if (item.response?.ok) {
            this.recordCurrentScenario('ai', this.snapshot.sourceLabel);
            this.persistDraftNow();
          }
          this.render();
        },
      });
      this.aiResults = results;
      this.aiFocusModelIdx = 0;
      const okCnt = results.filter((r) => Boolean(r.response?.ok)).length;
      if (okCnt > 0) {
        this.recordCurrentScenario('ai', this.snapshot.sourceLabel);
        this.persistDraftNow();
      }
      this.cb.showToast(
        okCnt > 0
          ? `AI 분석 완료 · ${okCnt}개 모델 결과가 자동으로 기록됐어요.`
          : results[0]?.error || 'AI 분석에 실패했어요.',
      );
    } catch (err) {
      this.cb.showToast(`국면 합성/분석 실패: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.aiRunning = false;
      this.aiProgressText = '';
      this.render();
    }
  }

  private launchPlayOn(): void {
    try {
      this.recordCurrentScenario('play');
      this.persistDraftNow(true);
      const synth = synthesizeScenarioEvents(this.snapshot, {
        sourceEvents: this.sourceEvents ?? undefined,
      });
      const pnum = pnumForMode(this.snapshot.mode);
      const playerName = this.cb.getPlayerName();
      const seatNames = this.snapshot.seats.map((st, idx) =>
        st.name.trim() || (idx === this.snapshot.heroSeat && playerName ? playerName : `${seatWindChar(idx, this.snapshot.oya, pnum)}가`),
      );
      this.cb.onPlayFromScenario({
        mode: this.snapshot.mode,
        events: synth.events,
        seatNames,
        humanSeat: this.snapshot.heroSeat,
        roundType: this.snapshot.roundType,
        // `synthesizeScenarioEvents` already freshly shuffled all hidden tiles + wall with legal random Riichi tenpai
        shuffleHiddenOpponents: false,
        // Exclude pre-edit prefix turns from post-match AI blunder grading so only Play-On moves are scored
        reviewStartStep: synth.stepIdx,
      });
    } catch (err) {
      this.cb.showToast(`이어 치기 준비 실패: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private openNanikiruPng(): void {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    const val = validateScenario(s);
    const bakazeKanji = { E: '東', S: '南', W: '西', N: '北' }[s.bakaze];
    const okEvals = this.aiResults.filter((r) => Boolean(r.response?.ok));
    const allModels: NanikiruModelRec[] = okEvals.map((ev) => {
      const resp = ev.response!;
      const mc = modelColorForVersion(ev.target.modelVersion);
      const tileProbs: Record<string, number> = {};
      const riichiProbs: Record<string, number> = {};
      for (const c of resp.candidates) {
        const rTile = extractRiichiTile(c.action);
        if (rTile) riichiProbs[rTile] = c.prob;
        else {
          const tc = actionBaseTile(c.action);
          if (tc) tileProbs[tc] = Math.max(tileProbs[tc] ?? 0, c.prob);
        }
      }
      return {
        id: ev.target.modelVersion,
        label: ev.target.label,
        shortLabel: ev.target.shortLabel,
        color: mc,
        bestAction: resp.best,
        bestProb: resp.candidates[0]?.prob ?? null,
        actualAction: resp.best,
        actualProb: resp.candidates[0]?.prob ?? null,
        tileProbs,
        riichiProbs,
        candidates: resp.candidates.map((c) => ({ action: c.action, prob: c.prob, ev: c.ev })),
      };
    });
    const primary = allModels[this.aiFocusModelIdx] ?? allModels[0] ?? null;
    const hero = s.seats[s.heroSeat];
    const snap: NanikiruSnapshot = {
      mode: s.mode,
      roundType: s.roundType,
      roundTitle: `${bakazeKanji}${s.kyoku}局`,
      turn: hero.river.length + 1,
      remaining: Math.max(0, val.remainingWall),
      honba: s.honba,
      kyotaku: s.kyotaku,
      doraMarkers: [...s.doraIndicators],
      seat: s.heroSeat,
      oya: s.oya,
      seatNames: s.seats.map((st, idx) => st.name.trim() || `${seatWindChar(idx, s.oya, pnum)}가`),
      seatWinds: s.seats.map((_, idx) => seatWindKanji(idx, s.oya, pnum)),
      scores: s.seats.map((st) => st.score),
      riichi: s.seats.map((st) => st.riichi),
      rivers: s.seats.map((st) =>
        st.river.map((r) => ({ tile: r.tile, tsumogiri: r.tsumogiri, riichi: r.riichi, called: Boolean(r.calledByMeldId) })),
      ),
      melds: s.seats.map((st, si) =>
        st.melds.map((m) => ({
          type: m.type,
          tiles: m.tiles,
          consumed: m.consumed,
          called: m.called,
          added: m.addedTile,
          sidePos: resolveMeldSidePos(m, si, pnum) ?? undefined,
        })),
      ),
      kitas: s.seats.map((st) => st.kitaCount),
      handTiles: [...hero.hand],
      drawnTile: s.turn.kind === 'self_tsumo' ? s.turn.drawnTile : null,
      triggerPai:
        s.turn.kind === 'opp_discard' && s.turn.triggerSeat != null
          ? s.seats[s.turn.triggerSeat]?.river.at(-1)?.tile
          : undefined,
      actualAction: primary?.bestAction ?? '',
      bestAction: primary?.bestAction ?? '',
      primaryModel: primary,
      allModels,
      tileProbs: primary?.tileProbs ?? {},
    };
    openNanikiruShareModal(snap, { initialMode: primary ? 'both' : 'quiz', showToast: this.cb.showToast });
  }

  // === Per-Zone Surgical Event Binders ===

  private discardHeroHandSlot(slotIdx: number): void {
    const s = this.snapshot;
    const hero = s.seats[s.heroSeat];
    const tile = slotIdx === -1 ? s.turn.drawnTile : hero.hand[slotIdx];
    if (!tile) return;

    if (this.editMode === 'playthrough') {
      const pt = derivePlaythroughState(s);
      if (pt.activeSeat === s.heroSeat) {
        const useRiichi = this.riverInputRiichi;
        this.riverInputRiichi = false;
        this.mutate(
          (sn) => {
            const nextPt = stepPlaythroughDiscard(sn, pt, tile, {
              tsumogiri: slotIdx === -1,
              riichi: useRiichi,
              fromHeroHandIdx: slotIdx,
            });
            this.cursor = { kind: 'river_add', seat: nextPt.activeSeat };
          },
          `내 타패 (${formatTileCodeZ(tile)})`,
        );
        return;
      }
    }

    const useRiichi = this.riverInputRiichi;
    this.mutate(
      (sn) => {
        const st = sn.seats[sn.heroSeat];
        const alreadyR = st.riichi && st.river.some((r) => r.riichi);
        const makeR = !alreadyR && useRiichi && !st.melds.some((m) => isOpenMeld(m));
        if (makeR) {
          setSeatRiichiWithStick(sn, sn.heroSeat, true);
          this.riverInputRiichi = false;
          this.riverInputTsumogiri = true;
        }
        const resolvedTsumo = resolveHeroDiscardFromHand(sn, tile, {
          fromHeroHandIdx: slotIdx,
          wantTsumogiri: slotIdx === -1,
          alreadyRiichi: alreadyR,
        });
        st.river.push({
          id: nextScenarioId('rv'),
          tile,
          tsumogiri: resolvedTsumo,
          riichi: makeR,
        });
        evictUnpinnedOpponentTile(sn, tile);
      },
      `내 손패 버리기 (${formatTileCodeZ(tile)})`,
      false,
    );
    this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
    this.render();
  }

  private bindQuickJumpButtons(scope: HTMLElement): void {
    scope.querySelector('#pr-ed-btn-discard-sel')?.addEventListener('click', () => {
      if (this.cursor.kind === 'hand' && this.cursor.slotIdx !== null) {
        this.discardHeroHandSlot(this.cursor.slotIdx);
      }
    });
    scope.querySelector('#pr-ed-btn-kakan-sel')?.addEventListener('click', () => {
      if (this.cursor.kind !== 'hand' || this.cursor.slotIdx === null) return;
      const h = this.snapshot.heroSeat;
      const hero = this.snapshot.seats[h];
      const tile = this.cursor.slotIdx === -1 ? this.snapshot.turn.drawnTile : hero.hand[this.cursor.slotIdx];
      if (!tile) return;
      const pm = hero.melds.find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(tile));
      if (!pm) return;
      this.upgradePonToKakan(h, pm.id, tile);
      this.cursor = { kind: 'hand', slotIdx: null, target: 'drawn' };
      this.render();
    });
    scope.querySelector('#pr-ed-btn-sort-hand')?.addEventListener('click', () => {
      this.mutate((sn) => {
        sn.seats[sn.heroSeat].hand = sortMjaiTiles(sn.seats[sn.heroSeat].hand);
      }, '내 손패 정렬');
    });
    scope.querySelector('#pr-ed-btn-add-hand')?.addEventListener('click', () => {
      this.dockTab = 'position';
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
      this.render();
    });
    scope.querySelectorAll<HTMLElement>('[data-ed-open-meldadd]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.furoTapAction = null;
        this.pendingChiRiver = null;
        this.cursor = { kind: 'meld_add', seat: Number(el.dataset.edOpenMeldadd) };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-kita-seat]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.snapshot.mode !== '3p') return;
        this.dockTab = 'position';
        this.cursor = { kind: 'kita', seat: Number(el.dataset.edKitaSeat) };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-cycle-wind]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.rotateSeatWinds();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-score]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'round';
        this.scoreFocusSeat = Number(el.dataset.edOpenScore);
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'expanded';
        this.render();
      }),
    );
  }

  /**
   * Rotate every seat's wind by +1 (東→南→西→北→東, 3P: 東→南→西→東)
   * while keeping every player's hand, river, melds, and score in its exact visual position
   * and preserving `oya === (kyoku - 1) % pnum`.
   */
  private rotateSeatWinds(step = 1): void {
    const pnum = pnumForMode(this.snapshot.mode);
    const delta = ((step % pnum) + pnum) % pnum;
    if (delta === 0) return;
    const nextHero = (this.snapshot.heroSeat + delta) % pnum;
    const nextWind = seatWindChar(nextHero, this.snapshot.oya, pnum);
    const shiftSeat = (idx: number) => (idx + delta) % pnum;
    this.mutate(
      (sn) => {
        const nextSeats = new Array(pnum);
        for (let i = 0; i < pnum; i++) {
          const st = sn.seats[i];
          const nextIdx = shiftSeat(i);
          st.seat = nextIdx;
          for (const r of st.river) {
            if (r.calledBySeat != null) r.calledBySeat = shiftSeat(r.calledBySeat);
          }
          for (const m of st.melds) {
            if (m.fromSeat != null) m.fromSeat = shiftSeat(m.fromSeat);
          }
          nextSeats[nextIdx] = st;
        }
        sn.seats = nextSeats;
        sn.heroSeat = shiftSeat(sn.heroSeat);
        if (sn.turn.triggerSeat != null) sn.turn.triggerSeat = shiftSeat(sn.turn.triggerSeat);
      },
      `내 자풍 변경 (${nextWind}가)`,
      false,
    );
    const c = this.cursor;
    if (c.kind === 'river_tile') {
      this.cursor = { ...c, seat: shiftSeat(c.seat), callerSeat: shiftSeat(c.callerSeat) };
    } else if (c.kind === 'river_add' || c.kind === 'meld_add' || c.kind === 'meld_edit' || c.kind === 'kita' || c.kind === 'opp_hand') {
      this.cursor = { ...c, seat: shiftSeat(c.seat) };
    }
    this.render();
  }

  private bindStageControlsEvents(scope: HTMLElement): void {
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-editmode]').forEach((b) =>
      b.addEventListener('click', () => {
        const next = b.dataset.edEditmode as EditMode;
        if (next === this.editMode) return;
        this.editMode = next;
        this.dockTab = 'position';
        if (next === 'playthrough') {
          const pt = derivePlaythroughState(this.snapshot);
          this.cursor = { kind: 'river_add', seat: pt.activeSeat };
          this.cb.showToast('순서대로 입력 모드: 오야부터 실제 대국 순서대로 패를 눌러 진행하세요.');
        } else {
          this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
          this.cb.showToast('자유편집 모드: 보드의 원하는 위치를 자유롭게 클릭해 수정하세요.');
        }
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-mode]').forEach((b) =>
      b.addEventListener('click', () => this.switchMode(b.dataset.edMode as GameMode)),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-stage-rt]').forEach((b) =>
      b.addEventListener('click', () => {
        const rt = Number(b.dataset.edStageRt) as 2 | 3;
        if (this.snapshot.roundType === rt) return;
        this.mutate((sn) => {
          sn.roundType = rt;
        }, `규칙 변경 (${rt === 2 ? '동풍전' : '반장전'})`);
      }),
    );
  }

  private clearAllBoard(): void {
    if (hasAnyScenarioContent(this.snapshot)) {
      this.recordCurrentScenario('auto');
    }
    const prevMode = this.snapshot.mode;
    const prevRt = this.snapshot.roundType;
    const prevAka = this.snapshot.akaEnabled;
    const blank = createBlankScenario(prevMode);
    blank.roundType = prevRt;
    blank.akaEnabled = prevAka;
    this.snapshot = blank;
    this.activeSessionHistoryId = null;
    this.pendingChiRiver = null;
    this.furoTapAction = null;
    this.centerPopover = null;
    this.riverInputRiichi = false;
    this.riverInputTsumogiri = false;
    this.recordHistory('전체 비우기');
    clearScenarioDraft();
    this.cursor =
      this.editMode === 'playthrough'
        ? { kind: 'river_add', seat: this.snapshot.oya }
        : { kind: 'hand', slotIdx: null, target: 'hand' };
    this.dockTab = 'position';
    this.clearAiResults();
    this.cb.showToast('전체 국면을 비웠습니다. (뒤로가기·제작 기록에서 복원 가능)');
    this.render();
  }

  private bindHeaderEvents(scope: HTMLElement): void {
    scope.querySelector('#pr-ed-back-lobby')?.addEventListener('click', () => {
      if (this.cb.canReturnToViewer?.() && this.cb.onReturnToViewer) {
        this.cb.onReturnToViewer();
      } else {
        this.enterLobbyView();
      }
    });
    scope.querySelector('#pr-ed-open-photo')?.addEventListener('click', () => {
      if (this.photoRef && this.photoRefHandle && window.innerWidth <= 899) {
        this.photoRefHandle.toggleMobilePopup();
        return;
      }
      this.openPhotoImport();
    });
    scope.querySelector('#pr-ed-turn-plus')?.addEventListener('click', () => {
      if (!advanceOneRoundTurn(this.snapshot)) {
        this.cb.showToast('남은 패산이 부족해 1순 진행할 수 없습니다.');
        return;
      }
      this.recordHistory('+1순 진행');
      this.clearAiResults();
      this.render();
    });
    scope.querySelector('#pr-ed-turn-minus')?.addEventListener('click', () => {
      if (!rewindOneRoundTurn(this.snapshot)) {
        this.cb.showToast('되돌릴 수 없는 버림패가 있습니다.');
        return;
      }
      this.recordHistory('-1순 되돌리기');
      this.clearAiResults();
      this.render();
    });
    scope.querySelector('#pr-ed-toggle-opp-reveal')?.addEventListener('click', () => {
      this.revealOppHands = !this.revealOppHands;
      this.render();
    });
    scope.querySelector('#pr-ed-undo')?.addEventListener('click', () => this.undo());
    scope.querySelector('#pr-ed-redo')?.addEventListener('click', () => this.redo());
    scope.querySelector('#pr-ed-hist-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.historyMenuOpen = !this.historyMenuOpen;
      this.render();
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-hist-jump]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.jumpToHistory(Number(b.dataset.edHistJump));
      }),
    );
    scope.querySelector('#pr-ed-clear-all')?.addEventListener('click', () => {
      this.historyMenuOpen = false;
      this.clearAllBoard();
    });
    scope.querySelector('#pr-ed-open-presets')?.addEventListener('click', () => {
      this.saveTitleDraft = defaultScenarioTitle(this.snapshot);
      this.presetsModalOpen = true;
      this.historyMenuOpen = false;
      this.render();
    });
    scope.querySelector('#pr-ed-open-import')?.addEventListener('click', () => {
      this.importModalOpen = true;
      this.historyMenuOpen = false;
      this.render();
    });
  }

  private bindCenterPopoverEvents(scope: HTMLElement): void {
    const pop = this.centerPopover;
    if (!pop) return;
    const pnum = pnumForMode(this.snapshot.mode);
    scope.querySelector('[data-ed-cpop-close]')?.addEventListener('click', () => {
      this.centerPopover = null;
      this.render();
    });

    if (pop.kind === 'round') {
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-cpop-bakaze]').forEach((b) =>
        b.addEventListener('click', () => {
          const w = b.dataset.edCpopBakaze as WindCode;
          this.mutate((sn) => {
            sn.bakaze = w;
          }, `장풍 변경 (${WIND_KO[w]}장)`);
        }),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-cpop-kyoku]').forEach((b) =>
        b.addEventListener('click', () => {
          const k = Number(b.dataset.edCpopKyoku);
          this.mutate((sn) => {
            sn.kyoku = k;
            sn.oya = (k - 1) % pnum;
          }, `국 변경 (${WIND_KO[this.snapshot.bakaze]}${k}국)`);
        }),
      );
      return;
    }

    if (pop.kind === 'sticks') {
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-cpop-honba]').forEach((b) =>
        b.addEventListener('click', () => {
          const v = b.dataset.edCpopHonba!;
          const next = v === 'reset' ? 0 : Math.max(0, this.snapshot.honba + Number(v));
          this.mutate((sn) => {
            sn.honba = next;
          }, `본장 변경 (${next})`);
        }),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-cpop-kyotaku]').forEach((b) =>
        b.addEventListener('click', () => {
          const v = b.dataset.edCpopKyotaku!;
          const next = v === 'reset' ? 0 : Math.max(0, this.snapshot.kyotaku + Number(v));
          this.mutate((sn) => {
            sn.kyotaku = next;
          }, `공탁 변경 (${next})`);
        }),
      );
      return;
    }

    // Score popover
    const si = Math.max(0, Math.min(pnum - 1, pop.seat));
    const targetSum = pnum === 3 ? 105000 : 100000;
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-cpop-nudge]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.dataset.edCpopNudge);
        this.mutate((sn) => {
          sn.seats[si].score += d;
        }, `${this.seatShortTitle(si)} 점수 ${d > 0 ? `+${d}` : d}`);
      }),
    );
    const scInp = scope.querySelector<HTMLInputElement>('#pr-ed-cpop-score-inp');
    scInp?.addEventListener('change', () => {
      const hVal = Math.trunc(Number(scInp.value) || 0);
      this.mutate((sn) => {
        sn.seats[si].score = hVal * 100;
      }, `${this.seatShortTitle(si)} 점수 (${(hVal * 100).toLocaleString()})`);
    });
    const nameInp = scope.querySelector<HTMLInputElement>('#pr-ed-cpop-name-inp');
    nameInp?.addEventListener('change', () => {
      const nextName = nameInp.value.trim().slice(0, 18);
      this.mutate((sn) => {
        sn.seats[si].name = nextName;
      }, `${this.seatShortTitle(si)} 이름 변경`);
    });
    scope.querySelector<HTMLInputElement>('#pr-ed-cpop-riichi')?.addEventListener('change', (ev) => {
      const on = (ev.target as HTMLInputElement).checked;
      this.mutate((sn) => {
        const st = sn.seats[si];
        setSeatRiichiWithStick(sn, si, on);
        if (on && st.river.length > 0 && !st.river.some((r) => r.riichi)) {
          st.river[st.river.length - 1].riichi = true;
        }
      }, `${this.seatShortTitle(si)} 리치 ${on ? '설정' : '해제'}`);
    });
    scope.querySelector('#pr-ed-cpop-autofill')?.addEventListener('click', () => {
      const otherSum = this.snapshot.seats.reduce((a, b, idx) => a + (idx === si ? 0 : b.score), 0);
      const nextScore = targetSum - this.snapshot.kyotaku * 1000 - otherSum;
      this.mutate((sn) => {
        sn.seats[si].score = nextScore;
      }, `${this.seatShortTitle(si)} 점수 자동 맞춤 (${nextScore.toLocaleString()})`);
    });
  }

  private bindBoardEvents(scope: HTMLElement): void {
    const pnum = pnumForMode(this.snapshot.mode);
    scope.querySelectorAll<HTMLElement>('[data-ed-cycle-rule]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const order: Array<1 | 2 | 3> = [3, 2, 1];
        const nextRt = order[(order.indexOf(this.snapshot.roundType) + 1) % order.length];
        const lbl = nextRt === 1 ? '일국전' : nextRt === 2 ? '동풍전' : '반장전';
        this.mutate((sn) => {
          sn.roundType = nextRt;
        }, `규칙 변경 (${lbl})`);
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-pop-round]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.centerPopover = this.centerPopover?.kind === 'round' ? null : { kind: 'round' };
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-pop-sticks]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.centerPopover = this.centerPopover?.kind === 'sticks' ? null : { kind: 'sticks' };
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-cycle-wind]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.rotateSeatWinds();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-score]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const seat = Number(el.dataset.edOpenScore);
        this.centerPopover =
          this.centerPopover?.kind === 'score' && this.centerPopover.seat === seat
            ? null
            : { kind: 'score', seat };
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-dora]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.cursor = { kind: 'dora' };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-opp]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.cursor = { kind: 'opp_hand', seat: Number(el.dataset.edOpenOpp) };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-rvadd]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        const seat = Number(el.dataset.edOpenRvadd);
        this.cursor = { kind: 'river_add', seat };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLElement>('[data-ed-open-meldadd]').forEach((el) =>
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.furoTapAction = null;
        this.pendingChiRiver = null;
        this.cursor = { kind: 'meld_add', seat: Number(el.dataset.edOpenMeldadd) };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-seat]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.cursor = { kind: 'meld_edit', seat: Number(b.dataset.edMeldSeat), meldId: b.dataset.edMeldId! };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-seat]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const seat = Number(b.dataset.edRvSeat);
        const tileId = b.dataset.edRvId!;
        this.dockTab = 'position';
        if (this.editMode === 'playthrough') {
          this.cursor = { kind: 'river_add', seat: derivePlaythroughState(this.snapshot).activeSeat };
        } else {
          const prevCaller =
            this.cursor.kind === 'river_tile' && this.cursor.seat === seat
              ? this.cursor.callerSeat
              : defaultCallerSeat(seat, this.snapshot.heroSeat, pnum);
          this.cursor = { kind: 'river_tile', seat, tileId, callerSeat: prevCaller };
        }
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      });
      b.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const seat = Number(b.dataset.edRvSeat);
        const tileId = b.dataset.edRvId!;
        const pt = derivePlaythroughState(this.snapshot);
        if (rewindPlaythroughToDiscard(this.snapshot, pt, seat, tileId)) {
          this.recordHistory(`${this.seatShortTitle(seat)} 버림패 시점으로 되감기`);
          this.clearAiResults();
          if (this.editMode === 'playthrough') {
            this.cursor = { kind: 'river_add', seat: derivePlaythroughState(this.snapshot).activeSeat };
          }
          this.cb.showToast('선택한 버림패 시점으로 되감았습니다.');
          this.render();
        }
      });
      b.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        const seat = Number(b.dataset.edRvSeat);
        const tileId = b.dataset.edRvId!;
        const idx = this.snapshot.seats[seat].river.findIndex((r) => r.id === tileId);
        if (idx < 0) return;
        const nextVal = !this.snapshot.seats[seat].river[idx].tsumogiri;
        this.mutate((sn) => {
          sn.seats[seat].river[idx].tsumogiri = nextVal;
        }, `${this.seatShortTitle(seat)} ${nextVal ? '쯔모기리' : '테다시'} 전환`);
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-kita-seat]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (this.snapshot.mode !== '3p') return;
        this.dockTab = 'position';
        this.cursor = { kind: 'kita', seat: Number(b.dataset.edKitaSeat) };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
  }

  private bindSelfRowEvents(scope: HTMLElement): void {
    scope.querySelectorAll<HTMLElement>('[data-ed-hand-del]').forEach((delEl) =>
      delEl.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const v = delEl.dataset.edHandDel!;
        const slotIdx = v === 'drawn' ? -1 : Number(v);
        this.cursor = { kind: 'hand', slotIdx, target: v === 'drawn' ? 'drawn' : 'hand' };
        this.deleteFocusedItem();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-hand-slot]').forEach((b) => {
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const v = b.dataset.edHandSlot!;
        const slotIdx = v === 'drawn' ? -1 : Number(v);
        this.dockTab = 'position';
        this.cursor = { kind: 'hand', slotIdx, target: v === 'drawn' ? 'drawn' : 'hand' };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      });
      b.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const v = b.dataset.edHandSlot!;
        const slotIdx = v === 'drawn' ? -1 : Number(v);
        this.cursor = { kind: 'hand', slotIdx, target: v === 'drawn' ? 'drawn' : 'hand' };
        this.deleteFocusedItem();
      });
      // Double-clicking a hand tile discards it straight from hand into hero's river!
      b.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const v = b.dataset.edHandSlot!;
        const slotIdx = v === 'drawn' ? -1 : Number(v);
        this.discardHeroHandSlot(slotIdx);
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-self-add]').forEach((b) =>
      b.addEventListener('click', () => {
        this.dockTab = 'position';
        this.cursor = { kind: 'hand', slotIdx: null, target: b.dataset.edSelfAdd === 'drawn' ? 'drawn' : 'hand' };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-seat]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.dockTab = 'position';
        this.cursor = { kind: 'meld_edit', seat: Number(b.dataset.edMeldSeat), meldId: b.dataset.edMeldId! };
        if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
        this.render();
      }),
    );
  }

  private bindContextEvents(
    scope: HTMLElement,
    val: ReturnType<typeof validateScenario>,
    pt: PlaythroughState,
  ): void {
    const pnum = pnumForMode(this.snapshot.mode);
    this.bindQuickJumpButtons(scope);

    // Playthrough buttons
    scope.querySelector('#pr-ed-pt-del')?.addEventListener('click', () => this.deleteFocusedItem());
    scope.querySelector('#pr-ed-pt-kita')?.addEventListener('click', () => {
      const seat = pt.activeSeat;
      this.mutate((sn) => {
        sn.seats[seat].kitaCount = Math.min(4, sn.seats[seat].kitaCount + 1);
        evictUnpinnedOpponentTile(sn, 'N');
      }, `${this.seatShortTitle(seat)} 北 빼기`);
    });
    scope.querySelector('#pr-ed-pt-selfkan')?.addEventListener('click', () => {
      const seat = pt.activeSeat;
      const st = this.snapshot.seats[seat];
      const selfPool = computeFuroAvailablePool(this.snapshot, seat, val.remainingByTile);
      // Auto-select the Kakan-eligible Pon tile (or 4-of-a-kind Ankan tile) so 1 tap completes it!
      let autoTile: string | null = null;
      if (st) {
        for (const m of st.melds) {
          if (m.type !== 'pon') continue;
          const b = baseTileCode(m.tiles[0]);
          const red = b === '5m' || b === '5p' || b === '5s' ? `${b}r` : '';
          if ((selfPool[b] ?? 0) + (red ? selfPool[red] ?? 0 : 0) >= 1) {
            autoTile = (red && (selfPool[red] ?? 0) > 0 && (selfPool[b] ?? 0) === 0) ? red : b;
            break;
          }
        }
        if (!autoTile) {
          for (const [tc, cnt] of Object.entries(selfPool)) {
            if (tc.endsWith('r')) continue;
            const red = tc === '5m' || tc === '5p' || tc === '5s' ? `${tc}r` : '';
            if (cnt + (red ? selfPool[red] ?? 0 : 0) >= 4) {
              autoTile = tc;
              break;
            }
          }
        }
      }
      if (autoTile) this.furoBaseTile = autoTile;
      this.furoTapAction = 'kan';
      this.cursor = { kind: 'meld_add', seat };
      this.render();
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-pt-call]').forEach((b) =>
      b.addEventListener('click', () => {
        const callType = b.dataset.edPtCall as 'chi' | 'pon' | 'daiminkan';
        const caller = Number(b.dataset.seat);
        const ld = pt.lastDiscard;
        if (!ld) return;
        if (callType === 'chi') {
          this.furoBaseTile = ld.tile;
          this.furoTapAction = 'chi';
          this.pendingChiRiver = { fromSeat: ld.seat, riverTileId: ld.tileId, tile: ld.tile };
          this.cursor = { kind: 'meld_add', seat: caller };
          this.render();
          return;
        }
        const needConsumed = callType === 'pon' ? 2 : 3;
        const cons = this.allocateConsumedForCall(caller, ld.tile, needConsumed, val.remainingByTile);
        if (!cons) {
          this.cb.showToast(`남은 ${formatTileCodeZ(ld.tile)} 패가 부족합니다.`);
          return;
        }
        this.commitNewMeld(caller, callType, [ld.tile, ...cons], ld.tile, cons, ld.seat, ld.tileId);
        this.cursor = { kind: 'river_add', seat: caller };
        this.render();
      }),
    );

    // Hand context actions
    scope.querySelector('#pr-ed-hand-discard-pt')?.addEventListener('click', () => {
      if (this.cursor.kind !== 'hand' || this.cursor.slotIdx === null) return;
      this.discardHeroHandSlot(this.cursor.slotIdx);
    });
    scope.querySelector('#pr-ed-hand-kakan')?.addEventListener('click', () => {
      if (this.cursor.kind !== 'hand' || this.cursor.slotIdx === null) return;
      const h = this.snapshot.heroSeat;
      const hero = this.snapshot.seats[h];
      const tile = this.cursor.slotIdx === -1 ? this.snapshot.turn.drawnTile : hero.hand[this.cursor.slotIdx];
      if (!tile) return;
      const pm = hero.melds.find((m) => m.type === 'pon' && baseTileCode(m.tiles[0]) === baseTileCode(tile));
      if (!pm) return;
      this.upgradePonToKakan(h, pm.id, tile);
      this.cursor = { kind: 'hand', slotIdx: null, target: 'drawn' };
      this.render();
    });
    scope.querySelector('#pr-ed-hand-ankan')?.addEventListener('click', () => {
      if (this.cursor.kind !== 'hand' || this.cursor.slotIdx === null) return;
      const h = this.snapshot.heroSeat;
      const hero = this.snapshot.seats[h];
      const tile = this.cursor.slotIdx === -1 ? this.snapshot.turn.drawnTile : hero.hand[this.cursor.slotIdx];
      if (!tile) return;
      const b = baseTileCode(tile);
      const all4 = hero.hand.filter((t) => baseTileCode(t) === b);
      if (
        this.snapshot.turn.kind === 'self_tsumo' &&
        this.snapshot.turn.drawnTile &&
        baseTileCode(this.snapshot.turn.drawnTile) === b
      ) {
        all4.push(this.snapshot.turn.drawnTile);
      }
      if (all4.length < 4) return;
      const tiles4 = sortMjaiTiles(all4.slice(0, 4));
      this.commitNewMeld(h, 'ankan', tiles4, '', tiles4);
      this.cursor = { kind: 'hand', slotIdx: null, target: 'drawn' };
      this.render();
    });
    scope.querySelector('#pr-ed-hand-make-drawn')?.addEventListener('click', () => {
      if (this.cursor.kind !== 'hand' || this.cursor.slotIdx == null || this.cursor.slotIdx < 0) return;
      const si = this.cursor.slotIdx;
      const pickedTile = this.snapshot.seats[this.snapshot.heroSeat].hand[si];
      this.mutate(
        (sn) => {
          const hero = sn.seats[sn.heroSeat];
          const picked = hero.hand.splice(si, 1)[0];
          if (sn.turn.drawnTile) hero.hand.push(sn.turn.drawnTile);
          hero.hand = sortMjaiTiles(hero.hand);
          sn.turn.drawnTile = picked;
        },
        `쯔모패 지정 (${pickedTile})`,
        false,
      );
      this.cursor = { kind: 'hand', slotIdx: -1, target: 'drawn' };
      this.render();
    });
    scope.querySelector('#pr-ed-hand-del-slot')?.addEventListener('click', () => this.deleteFocusedItem());
    scope.querySelector('#pr-ed-hand-sort')?.addEventListener('click', () => {
      this.mutate((sn) => {
        sn.seats[sn.heroSeat].hand = sortMjaiTiles(sn.seats[sn.heroSeat].hand);
      }, '내 손패 정렬');
    });
    scope.querySelector('#pr-ed-hand-clear')?.addEventListener('click', () => {
      this.mutate(
        (sn) => {
          sn.seats[sn.heroSeat].hand = [];
          sn.turn.drawnTile = null;
        },
        '내 손패 비우기',
        false,
      );
      this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      this.render();
    });
    scope.querySelector('#pr-ed-rivers-clear')?.addEventListener('click', () => {
      this.mutate(
        (sn) => {
          for (let i = 0; i < sn.seats.length; i++) {
            sn.seats[i].river = [];
            setSeatRiichiWithStick(sn, i, false);
            sn.seats[i].melds = sn.seats[i].melds.filter((m) => m.type === 'ankan');
          }
        },
        '전체 버림패 비우기',
        false,
      );
      this.cursor =
        this.editMode === 'playthrough'
          ? { kind: 'river_add', seat: this.snapshot.oya % pnum }
          : { kind: 'hand', slotIdx: null, target: 'hand' };
      this.render();
    });
    scope.querySelector('#pr-ed-all-clear')?.addEventListener('click', () => {
      this.clearAllBoard();
    });

    // River-add / shared toggles
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-tsumogiri]').forEach((b) =>
      b.addEventListener('click', () => {
        this.riverInputTsumogiri = b.dataset.edRvTsumogiri === '1';
        this.render();
      }),
    );
    scope.querySelector('#pr-ed-rv-add-riichi-tog')?.addEventListener('click', () => {
      this.riverInputRiichi = !this.riverInputRiichi;
      this.render();
    });
    scope.querySelector('#pr-ed-rv-pop-last')?.addEventListener('click', () => this.deleteFocusedItem());
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-kita-delta]').forEach((b) =>
      b.addEventListener('click', () => {
        const seat = Number(b.dataset.edKitaDelta);
        const d = Number(b.dataset.delta);
        this.mutate((sn) => {
          const next = Math.max(0, Math.min(4, sn.seats[seat].kitaCount + d));
          if (next > sn.seats[seat].kitaCount) evictUnpinnedOpponentTile(sn, 'N');
          sn.seats[seat].kitaCount = next;
        }, `${this.seatShortTitle(seat)} 북빼기 변경`);
      }),
    );

    // River-tile actions (Free mode)
    if (this.cursor.kind === 'river_tile') {
      const c = this.cursor;
      const st = this.snapshot.seats[c.seat];
      const idx = st.river.findIndex((r) => r.id === c.tileId);
      const rt = idx >= 0 ? st.river[idx] : null;

      scope.querySelector('#pr-ed-rv-jump-meld')?.addEventListener('click', () => {
        if (!rt?.calledByMeldId || rt.calledBySeat == null) return;
        this.cursor = { kind: 'meld_edit', seat: rt.calledBySeat, meldId: rt.calledByMeldId };
        this.render();
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-caller]').forEach((b) =>
        b.addEventListener('click', () => {
          this.cursor = { ...c, callerSeat: Number(b.dataset.edRvCaller) };
          this.render();
        }),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-set-tsumo]').forEach((b) =>
        b.addEventListener('click', () => {
          if (idx < 0) return;
          const want = b.dataset.edRvSetTsumo === '1';
          if (st.river[idx].tsumogiri === want) return;
          this.mutate((sn) => {
            sn.seats[c.seat].river[idx].tsumogiri = want;
          }, `${this.seatShortTitle(c.seat)} ${want ? '쯔모기리' : '테다시'} 전환`);
        }),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-act]').forEach((b) =>
        b.addEventListener('click', () => {
          if (idx < 0) return;
          const act = b.dataset.edRvAct!;
          if (act === 'left' && idx > 0) {
            this.mutate((sn) => {
              const rv = sn.seats[c.seat].river;
              [rv[idx - 1], rv[idx]] = [rv[idx], rv[idx - 1]];
            }, `${this.seatShortTitle(c.seat)} 버림패 앞으로 이동`);
          } else if (act === 'right' && idx < st.river.length - 1) {
            this.mutate((sn) => {
              const rv = sn.seats[c.seat].river;
              [rv[idx], rv[idx + 1]] = [rv[idx + 1], rv[idx]];
            }, `${this.seatShortTitle(c.seat)} 버림패 뒤로 이동`);
          } else if (act === 'riichi') {
            const wasR = st.river[idx].riichi;
            if (!wasR && st.melds.some((m) => isOpenMeld(m))) {
              this.cb.showToast('오픈 후로가 있어 리치 선언패로 꺾을 수 없습니다.');
              return;
            }
            this.mutate((sn) => {
              const tSeat = sn.seats[c.seat];
              for (const x of tSeat.river) x.riichi = false;
              if (!wasR) {
                tSeat.river[idx].riichi = true;
                setSeatRiichiWithStick(sn, c.seat, true);
                for (let k = idx + 1; k < tSeat.river.length; k++) tSeat.river[k].tsumogiri = true;
              } else {
                setSeatRiichiWithStick(sn, c.seat, false);
              }
            }, `${this.seatShortTitle(c.seat)} 리치 선언패 ${wasR ? '해제' : '꺾기'}`);
          } else if (act === 'delete') {
            this.deleteFocusedItem();
          }
        }),
      );
      scope.querySelector('#pr-ed-rv-toggle-trigger')?.addEventListener('click', () => {
        const isAlready =
          this.snapshot.turn.kind === 'opp_discard' && this.snapshot.turn.triggerSeat === c.seat;
        this.mutate((sn) => {
          if (isAlready) {
            sn.turn.kind = 'self_tsumo';
            sn.turn.triggerSeat = null;
          } else {
            const hero = sn.seats[sn.heroSeat];
            const needBase = expectedConcealedCount(hero.melds.length);
            sn.turn.kind = 'opp_discard';
            sn.turn.triggerSeat = c.seat;
            sn.turn.drawnTile = null;
            if (hero.hand.length > needBase) hero.hand = hero.hand.slice(0, needBase);
          }
        }, isAlready ? '상대 타패 대응 해제' : `${this.seatShortTitle(c.seat)} 타패 대응 분석 설정`);
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-rv-call]').forEach((b) =>
        b.addEventListener('click', () => {
          if (!rt) return;
          const callType = b.dataset.edRvCall as 'chi' | 'pon' | 'daiminkan';
          const otherSeats = Array.from({ length: pnum }, (_, i) => i).filter((i) => i !== c.seat);
          const caller = otherSeats.includes(c.callerSeat)
            ? c.callerSeat
            : defaultCallerSeat(c.seat, this.snapshot.heroSeat, pnum);
          if (callType === 'chi') {
            this.furoBaseTile = rt.tile;
            this.furoTapAction = 'chi';
            this.pendingChiRiver = { fromSeat: c.seat, riverTileId: rt.id, tile: rt.tile };
            this.cursor = { kind: 'meld_add', seat: caller };
            this.render();
            return;
          }
          const needConsumed = callType === 'pon' ? 2 : 3;
          const cons = this.allocateConsumedForCall(caller, rt.tile, needConsumed, val.remainingByTile);
          if (!cons) {
            this.cb.showToast(`남은 ${formatTileCodeZ(rt.tile)} 패가 부족합니다.`);
            return;
          }
          this.commitNewMeld(caller, callType, [rt.tile, ...cons], rt.tile, cons, c.seat, rt.id);
        }),
      );
    }

    // Meld-add actions (170ms press-and-hold Radial Furo Lever + 1-Tap)
    if (this.cursor.kind === 'meld_add') {
      const seat = this.cursor.seat;
      scope.querySelector('#pr-ed-meld-replace-cancel')?.addEventListener('click', () => {
        const rep = this.replacingMeld;
        this.replacingMeld = null;
        this.furoTapAction = null;
        if (rep) {
          this.cursor = { kind: 'meld_edit', seat: rep.seat, meldId: rep.meldId };
        }
        this.render();
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-owner]').forEach((b) =>
        b.addEventListener('click', () => {
          this.furoTapAction = null;
          this.pendingChiRiver = null;
          this.replacingMeld = null;
          this.cursor = { kind: 'meld_add', seat: Number(b.dataset.edMeldOwner) };
          this.render();
        }),
      );
      scope.querySelector<HTMLInputElement>('#pr-ed-furo-red')?.addEventListener('change', (ev) => {
        this.furoUseRed = (ev.target as HTMLInputElement).checked;
        this.render();
      });
      const getFuroOpts = (action: FuroLeverAction) =>
        this.buildFuroOptsForSeat(seat, action, val.remainingByTile);
      attachFuroLeverHandlers(scope, {
        getOptions: getFuroOpts,
        onCommit: (opt) => this.commitFuroOption(seat, opt),
        onTap: (action) => {
          this.furoTapAction = this.furoTapAction === action ? null : action;
          this.render();
        },
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-furo-tap-dir]').forEach((b) =>
        b.addEventListener('click', () => {
          if (!this.furoTapAction) return;
          const dir = b.dataset.edFuroTapDir as FuroDir;
          const opt = getFuroOpts(this.furoTapAction)[dir];
          if (opt && !opt.disabled) this.commitFuroOption(seat, opt);
        }),
      );
    }

    // Meld-edit actions
    if (this.cursor.kind === 'meld_edit') {
      const c = this.cursor;
      scope.querySelector('#pr-ed-meld-replace')?.addEventListener('click', () => {
        const m = this.snapshot.seats[c.seat]?.melds.find((x) => x.id === c.meldId);
        if (!m) return;
        this.replacingMeld = { seat: c.seat, meldId: c.meldId };
        this.furoBaseTile = m.called || m.tiles[0] || '5p';
        this.furoUseRed = m.tiles.some((t) => t === '5mr' || t === '5pr' || t === '5sr');
        this.furoTapAction = m.type === 'chi' ? 'chi' : m.type === 'pon' ? 'pon' : 'kan';
        this.pendingChiRiver = null;
        this.cursor = { kind: 'meld_add', seat: c.seat };
        this.render();
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-called]').forEach((b) =>
        b.addEventListener('click', () => {
          const nextCalled = b.dataset.edMeldCalled!;
          this.mutate((sn) => {
            const m = sn.seats[c.seat]?.melds.find((x) => x.id === c.meldId);
            if (!m || m.type !== 'chi' || m.called === nextCalled) return;
            const idx = m.tiles.indexOf(nextCalled);
            if (idx < 0) return;
            m.called = nextCalled;
            m.consumed = m.tiles.filter((_, i) => i !== idx);
            if (m.fromSeat != null && m.riverTileId) {
              const rv = sn.seats[m.fromSeat]?.river.find((r) => r.id === m.riverTileId);
              if (rv) rv.tile = nextCalled;
            }
          }, `${this.seatShortTitle(c.seat)} 치 울음패 변경 (${formatTileCodeZ(nextCalled)})`);
        }),
      );
      scope.querySelector('#pr-ed-meld-kakan')?.addEventListener('click', () => {
        this.upgradePonToKakan(c.seat, c.meldId);
      });
      scope.querySelector('#pr-ed-meld-del')?.addEventListener('click', () => {
        this.removeMeldById(c.seat, c.meldId);
        this.cursor = { kind: 'meld_add', seat: c.seat };
        this.render();
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-move]').forEach((b) =>
        b.addEventListener('click', () => {
          const dir = Number(b.dataset.edMeldMove);
          this.mutate((sn) => {
            const arr = sn.seats[c.seat].melds;
            const idx = arr.findIndex((m) => m.id === c.meldId);
            const next = idx + dir;
            if (idx >= 0 && next >= 0 && next < arr.length) [arr[idx], arr[next]] = [arr[next], arr[idx]];
          }, `${this.seatShortTitle(c.seat)} 후로 순서 이동`);
        }),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-from]').forEach((b) =>
        b.addEventListener('click', () => this.changeMeldFromSeat(c.seat, c.meldId, Number(b.dataset.edMeldFrom))),
      );
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-meld-rshift]').forEach((b) =>
        b.addEventListener('click', () => {
          const dir = Number(b.dataset.edMeldRshift);
          this.mutate((sn) => {
            const m = sn.seats[c.seat].melds.find((x) => x.id === c.meldId);
            if (!m || m.fromSeat == null || !m.riverTileId) return;
            const rv = sn.seats[m.fromSeat].river;
            const idx = rv.findIndex((r) => r.id === m.riverTileId);
            const next = idx + dir;
            if (idx >= 0 && next >= 0 && next < rv.length) [rv[idx], rv[next]] = [rv[next], rv[idx]];
          }, '후로 대상 버림패 위치 이동');
        }),
      );
    }

    // Dora actions
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-dora-del]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.edDoraDel);
        const prev = this.snapshot.doraIndicators[idx];
        this.mutate((sn) => {
          sn.doraIndicators.splice(idx, 1);
        }, `도라표시패 삭제 (${formatTileCodeZ(prev || '')})`);
      }),
    );

    // 3P Kita actions
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-kita-set]').forEach((b) =>
      b.addEventListener('click', () => {
        const si = Number(b.dataset.edKitaSet);
        const cnt = Number(b.dataset.cnt);
        if (this.snapshot.seats[si].kitaCount === cnt) return;
        this.cursor = { kind: 'kita', seat: si };
        this.mutate((sn) => {
          const prev = sn.seats[si].kitaCount;
          sn.seats[si].kitaCount = Math.max(0, Math.min(4, cnt));
          for (let k = prev; k < sn.seats[si].kitaCount; k++) evictUnpinnedOpponentTile(sn, 'N');
        }, `${this.seatShortTitle(si)} 북빼기 ${cnt}장`);
      }),
    );

    // Opp-hand actions (비공개 상태로 두기 / 채워넣기 / 비우기)
    if (this.cursor.kind === 'opp_hand') {
      const os = this.cursor.seat;
      scope.querySelector('#pr-ed-opp-keep-hidden')?.addEventListener('click', () => {
        this.mutate((sn) => {
          sn.seats[os].hand = [];
          sn.seats[os].handPinned = false;
        }, `${this.seatShortTitle(os)} 비공개 상태로 두기`);
      });
      scope.querySelector('#pr-ed-opp-autofill')?.addEventListener('click', () => {
        this.fillOpponentHandNow(os);
      });
      scope.querySelector('#pr-ed-opp-clear')?.addEventListener('click', () => {
        this.mutate((sn) => {
          sn.seats[os].hand = [];
          sn.seats[os].handPinned = false;
        }, `${this.seatShortTitle(os)} 상대 손패 비우기`);
      });
      const applyOppShorthand = () => {
        const inp = scope.querySelector<HTMLInputElement>('#pr-ed-opp-short-inp');
        if (!inp) return;
        const raw = inp.value.trim();
        if (!raw) {
          this.mutate((sn) => {
            sn.seats[os].hand = [];
            sn.seats[os].handPinned = false;
          }, `${this.seatShortTitle(os)} 비공개 상태로 두기`);
          return;
        }
        const parsed = parseShorthandTiles(raw, this.snapshot.mode);
        const need = expectedConcealedCount(this.snapshot.seats[os].melds.length);
        const tiles = sortMjaiTiles(parsed.tiles.slice(0, need));
        this.revealOppHands = true;
        this.mutate((sn) => {
          sn.seats[os].hand = tiles;
          sn.seats[os].handPinned = tiles.length > 0;
        }, `${this.seatShortTitle(os)} 상대 손패 속기 편집`);
      };
      scope.querySelector('#pr-ed-opp-short-apply')?.addEventListener('click', applyOppShorthand);
      scope.querySelector<HTMLInputElement>('#pr-ed-opp-short-inp')?.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          applyOppShorthand();
        }
      });
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-opp-del]').forEach((b) =>
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.edOppDel);
          this.mutate((sn) => {
            sn.seats[os].hand.splice(idx, 1);
            if (sn.seats[os].hand.length === 0) sn.seats[os].handPinned = false;
          }, `${this.seatShortTitle(os)} 상대 손패 삭제`);
        }),
      );
    }
  }

  private bindRoundTabEvents(scope: HTMLElement): void {
    const s = this.snapshot;
    const pnum = pnumForMode(s.mode);
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-rule-val]').forEach((b) =>
      b.addEventListener('click', () => {
        const rt = Number(b.dataset.edRuleVal) as 1 | 2 | 3;
        const lbl = rt === 1 ? '일국전' : rt === 2 ? '동풍전' : '반장전';
        this.mutate((sn) => {
          sn.roundType = rt;
        }, `규칙 변경 (${lbl})`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-hero-wind]').forEach((b) =>
      b.addEventListener('click', () => {
        const targetWind = Number(b.dataset.edHeroWind);
        const curWind = (this.snapshot.heroSeat - this.snapshot.oya + pnum) % pnum;
        const delta = (targetWind - curWind + pnum) % pnum;
        if (delta > 0) this.rotateSeatWinds(delta);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-kyoku-step]').forEach((b) =>
      b.addEventListener('click', () => {
        const step = Number(b.dataset.edKyokuStep);
        const total = ROUND_WINDS.length * pnum;
        const curIdx = ROUND_WINDS.indexOf(s.bakaze) * pnum + (s.kyoku - 1);
        const nextIdx = (curIdx + step + total) % total;
        const nextW = ROUND_WINDS[Math.floor(nextIdx / pnum)];
        const nextK = (nextIdx % pnum) + 1;
        this.mutate((sn) => {
          sn.bakaze = nextW;
          sn.kyoku = nextK;
          sn.oya = (nextK - 1) % pnum;
        }, `국 변경 (${WIND_KO[nextW]}${nextK}국)`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-honba]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.dataset.edHonba);
        this.mutate((sn) => {
          sn.honba = Math.max(0, sn.honba + d);
        }, `본장 변경 (${Math.max(0, s.honba + d)})`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-kyotaku]').forEach((b) =>
      b.addEventListener('click', () => {
        const d = Number(b.dataset.edKyotaku);
        this.mutate((sn) => {
          sn.kyotaku = Math.max(0, sn.kyotaku + d);
        }, `공탁 변경 (${Math.max(0, s.kyotaku + d)})`);
      }),
    );
    scope.querySelector<HTMLInputElement>('#pr-ed-aka')?.addEventListener('change', (ev) => {
      const on = (ev.target as HTMLInputElement).checked;
      this.mutate((sn) => {
        sn.akaEnabled = on;
      }, `적도라 ${on ? '켜기' : '끄기'}`);
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-turn]').forEach((b) =>
      b.addEventListener('click', () => {
        const nextKind = b.dataset.edTurn as TurnKind;
        const lbl = nextKind === 'self_tsumo' ? '내 쯔모' : nextKind === 'self_after_call' ? '후로 직후' : '상대 타패';
        this.mutate((sn) => {
          const hero = sn.seats[sn.heroSeat];
          const needBase = expectedConcealedCount(hero.melds.length);
          if (sn.turn.kind === 'self_tsumo' && nextKind === 'self_after_call' && sn.turn.drawnTile) {
            hero.hand.push(sn.turn.drawnTile);
            sn.turn.drawnTile = null;
          } else if (sn.turn.kind === 'self_after_call' && nextKind === 'self_tsumo' && hero.hand.length > needBase) {
            sn.turn.drawnTile = hero.hand.pop() ?? null;
          } else if (nextKind === 'opp_discard') {
            sn.turn.drawnTile = null;
            if (hero.hand.length > needBase) hero.hand = hero.hand.slice(0, needBase);
            if (sn.turn.triggerSeat == null || sn.turn.triggerSeat === sn.heroSeat) {
              sn.turn.triggerSeat = (sn.heroSeat + pnum - 1) % pnum;
            }
          }
          sn.turn.kind = nextKind;
        }, `차례 변경 (${lbl})`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-trigger-seat]').forEach((b) =>
      b.addEventListener('click', () => {
        const ts = Number(b.dataset.edTriggerSeat);
        this.mutate((sn) => {
          sn.turn.triggerSeat = ts;
        }, `타패자 변경 (${this.seatShortTitle(ts)})`);
      }),
    );

    const targetSum = pnum === 3 ? 105000 : 100000;
    const updateLiveSumUi = () => {
      const curSum =
        Array.from({ length: pnum }, (_, si) => this.snapshot.seats[si].score).reduce((a, b) => a + b, 0) +
        this.snapshot.kyotaku * 1000;
      const diff = targetSum - curSum;
      const badge = scope.querySelector<HTMLElement>('#pr-ed-live-sum');
      if (badge) {
        badge.textContent = `${curSum.toLocaleString()}${diff !== 0 ? ` (${diff > 0 ? '+' : ''}${diff.toLocaleString()})` : ' ✓'}`;
        badge.classList.toggle('is-ok', diff === 0);
      }
      scope.querySelectorAll<HTMLButtonElement>('[data-ed-autofill-seat]').forEach((btn) => {
        btn.classList.toggle('is-lit', diff !== 0);
      });
    };

    scope.querySelectorAll<HTMLInputElement>('[data-ed-score-h]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const si = Number(inp.dataset.edScoreH);
        this.snapshot.seats[si].score = Math.trunc(Number(inp.value) || 0) * 100;
        const boardSc = this.container?.querySelector<HTMLElement>(`.pr-ed-sc-btn[data-ed-open-score="${si}"]`);
        if (boardSc) boardSc.innerHTML = fmtScoreMiai(this.snapshot.seats[si].score);
        updateLiveSumUi();
      });
      inp.addEventListener('change', () => {
        const si = Number(inp.dataset.edScoreH);
        this.recordHistory(`${this.seatShortTitle(si)} 점수 수정`);
        this.clearAiResults();
        this.patchHeaderOnly();
      });
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-score-nudge]').forEach((b) =>
      b.addEventListener('click', () => {
        const si = Number(b.dataset.edScoreNudge);
        const delta = Number(b.dataset.delta);
        this.mutate((sn) => {
          sn.seats[si].score += delta;
        }, `${this.seatShortTitle(si)} 점수 ${delta > 0 ? `+${delta}` : delta}`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-autofill-seat]').forEach((b) =>
      b.addEventListener('click', () => {
        const si = Number(b.dataset.edAutofillSeat);
        this.mutate((sn) => {
          const others = sn.seats.reduce((acc, st, idx) => (idx === si ? acc : acc + st.score), 0);
          sn.seats[si].score = targetSum - others - sn.kyotaku * 1000;
        }, `${this.seatShortTitle(si)} 점수 자동 맞춤`);
      }),
    );
    scope.querySelector('#pr-ed-score-reset')?.addEventListener('click', () => {
      this.mutate((sn) => {
        const base = defaultStartScore(sn.mode);
        for (const st of sn.seats) st.score = base;
      }, '점수 초기화');
    });
    scope.querySelectorAll<HTMLInputElement>('[data-ed-name-seat]').forEach((inp) =>
      inp.addEventListener('change', () => {
        const si = Number(inp.dataset.edNameSeat);
        this.mutate((sn) => {
          sn.seats[si].name = inp.value.trim();
        }, `${this.seatShortTitle(si)} 이름 수정`);
      }),
    );
    scope.querySelectorAll<HTMLInputElement>('[data-ed-seat-riichi]').forEach((chk) =>
      chk.addEventListener('change', () => {
        const si = Number(chk.dataset.edSeatRiichi);
        const on = chk.checked;
        this.mutate((sn) => {
          const st = sn.seats[si];
          setSeatRiichiWithStick(sn, si, on);
          if (on && !st.river.some((r) => r.riichi) && st.river.length > 0) {
            const last = [...st.river].reverse().find((r) => !r.calledByMeldId) ?? st.river[st.river.length - 1];
            last.riichi = true;
          }
        }, `${this.seatShortTitle(si)} 리치 ${on ? '설정' : '해제'}`);
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-sc-kita]').forEach((b) =>
      b.addEventListener('click', () => {
        const si = Number(b.dataset.edScKita);
        const delta = Number(b.dataset.delta);
        this.mutate((sn) => {
          const next = Math.max(0, Math.min(4, sn.seats[si].kitaCount + delta));
          if (next > sn.seats[si].kitaCount) evictUnpinnedOpponentTile(sn, 'N');
          sn.seats[si].kitaCount = next;
        }, `${this.seatShortTitle(si)} 북빼기 변경`);
      }),
    );
  }

  private bindResultTabEvents(scope: HTMLElement): void {
    scope.querySelector('#pr-ed-share-png')?.addEventListener('click', () => this.openNanikiruPng());
    scope.querySelector('#pr-ed-open-viewer')?.addEventListener('click', () => {
      const ok = this.aiResults.filter((r) => Boolean(r.response?.ok));
      const synth = this.ensureAiSynth();
      if (!ok.length || !synth) return;
      const sharedId = `custom_${Date.now().toString(36)}`;
      const revs = ok.map((item) =>
        buildSnapshotReviewResult({ snapshot: this.snapshot, synth, evalItem: item, paipuId: sharedId }),
      );
      const primary = revs[this.aiFocusModelIdx] ?? revs[0];
      this.cb.onOpenInViewer(primary, revs.filter((r) => r !== primary), this.snapshot.heroSeat);
    });
    scope.querySelector('#pr-ed-save-library')?.addEventListener('click', () => {
      const ok = this.aiResults.filter((r) => Boolean(r.response?.ok));
      const synth = this.ensureAiSynth();
      if (!ok.length || !synth) return;
      const sharedId = `custom_${Date.now().toString(36)}`;
      const revs = ok.map((item) =>
        buildSnapshotReviewResult({ snapshot: this.snapshot, synth, evalItem: item, paipuId: sharedId }),
      );
      void this.cb.onSaveToLibrary(revs, this.snapshot.heroSeat).then(() => this.cb.showToast('복기 기록에 저장했어요.'));
    });
    scope.querySelector('#pr-ed-copy-json')?.addEventListener('click', () => {
      try {
        this.recordCurrentScenario('export');
        const syn = synthesizeScenarioEvents(this.snapshot, { sourceEvents: this.sourceEvents ?? undefined });
        const doc = exportScenarioToTenhouJson(this.snapshot, syn);
        void navigator.clipboard.writeText(JSON.stringify(doc)).then(() =>
          this.cb.showToast('천봉 JSON이 복사되었습니다.'),
        );
      } catch (err) {
        this.cb.showToast(err instanceof Error ? err.message : 'JSON 생성 실패');
      }
    });
    scope.querySelector('#pr-ed-dl-json')?.addEventListener('click', () => {
      try {
        this.recordCurrentScenario('export');
        const syn = synthesizeScenarioEvents(this.snapshot, { sourceEvents: this.sourceEvents ?? undefined });
        const doc = exportScenarioToTenhouJson(this.snapshot, syn);
        const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scenario-${this.snapshot.mode}-${this.snapshot.bakaze}${this.snapshot.kyoku}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (err) {
        this.cb.showToast(err instanceof Error ? err.message : 'JSON 다운로드 실패');
      }
    });
    scope.querySelector('#pr-ed-open-tenhou')?.addEventListener('click', () => {
      try {
        this.recordCurrentScenario('export');
        const syn = synthesizeScenarioEvents(this.snapshot, { sourceEvents: this.sourceEvents ?? undefined });
        const doc = exportScenarioToTenhouJson(this.snapshot, syn);
        const url = buildTenhouViewerUrl(doc, this.snapshot.heroSeat);
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch (err) {
        this.cb.showToast(err instanceof Error ? err.message : '천봉 링크 생성 실패');
      }
    });
    scope.querySelector('#pr-ed-copy-mjai')?.addEventListener('click', () => {
      try {
        this.recordCurrentScenario('export');
        const syn = synthesizeScenarioEvents(this.snapshot, {
          appendRyukyokuTail: true,
          sourceEvents: this.sourceEvents ?? undefined,
        });
        void navigator.clipboard.writeText(syn.events.map((e) => JSON.stringify(e)).join('\n')).then(() =>
          this.cb.showToast('MJAI JSONL이 복사되었습니다.'),
        );
      } catch (err) {
        this.cb.showToast(err instanceof Error ? err.message : 'MJAI 생성 실패');
      }
    });
    scope.querySelector('#pr-ed-dl-mjai')?.addEventListener('click', () => {
      try {
        this.recordCurrentScenario('export');
        const syn = synthesizeScenarioEvents(this.snapshot, {
          appendRyukyokuTail: true,
          sourceEvents: this.sourceEvents ?? undefined,
        });
        const blob = new Blob([syn.events.map((e) => JSON.stringify(e)).join('\n')], { type: 'application/x-ndjson' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `scenario-${this.snapshot.mode}-${this.snapshot.bakaze}${this.snapshot.kyoku}.jsonl`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (err) {
        this.cb.showToast(err instanceof Error ? err.message : 'MJAI 다운로드 실패');
      }
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-res-idx]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiFocusModelIdx = Number(b.dataset.edResIdx);
        this.render();
      }),
    );
  }

  private bindFooterEvents(scope: HTMLElement): void {
    scope.querySelector('#pr-ed-goto-models')?.addEventListener('click', () => this.cb.onGoToModels());
    const valBar = scope.querySelector<HTMLElement>('#pr-ed-val-bar');
    const moreBtn = scope.querySelector<HTMLButtonElement>('#pr-ed-val-more-btn');
    valBar?.addEventListener('mouseleave', () => {
      valBar.classList.remove('is-dismissed');
    });
    moreBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.valBarExpanded = !this.valBarExpanded;
      this.render();
    });
    scope.querySelector('#pr-ed-autofix')?.addEventListener('click', () => {
      const res = autoFixScenario(this.snapshot);
      if (res.changed) {
        this.recordHistory('자동 보정');
        this.clearAiResults();
        this.cb.showToast(`자동 보정: ${res.summary.slice(0, 2).join(', ')}`);
        this.render();
      } else {
        this.cb.showToast('자동 보정할 항목이 없습니다.');
      }
    });
    const focusIssueTarget = (b: HTMLButtonElement) => {
      const tab = b.dataset.edFixTab;
      const code = b.dataset.edFixCode || '';
      const seat = b.dataset.edFixSeat != null ? Number(b.dataset.edFixSeat) : this.snapshot.heroSeat;
      if (code === 'dora_missing' || code === 'dora_kan_mismatch') {
        this.dockTab = 'position';
        this.cursor = { kind: 'dora' };
      } else if (code === 'drawn_tile_missing') {
        this.dockTab = 'position';
        this.cursor = { kind: 'hand', slotIdx: null, target: 'drawn' };
      } else if (code === 'opp_hand_count') {
        this.dockTab = 'position';
        this.cursor = { kind: 'opp_hand', seat };
      } else if (tab === 'hand') {
        this.dockTab = 'position';
        this.cursor = { kind: 'hand', slotIdx: null, target: 'hand' };
      } else if (tab === 'river') {
        this.dockTab = 'position';
        this.cursor = { kind: 'river_add', seat };
      } else if (tab === 'meld') {
        this.dockTab = 'position';
        this.cursor = { kind: 'meld_add', seat };
      } else {
        this.dockTab = 'round';
      }
      if (this.mobileDockState === 'collapsed') this.mobileDockState = 'balanced';
    };
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-fix-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        if (b.id === 'pr-ed-val-toggle-link') {
          this.valBarExpanded = !this.valBarExpanded;
          if (this.valBarExpanded) focusIssueTarget(b);
          this.render();
          return;
        }
        focusIssueTarget(b);
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-model-key]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.edModelKey!;
        if (this.selectedTargetKeys.has(k)) {
          if (this.selectedTargetKeys.size > 1) this.selectedTargetKeys.delete(k);
        } else {
          if (this.selectedTargetKeys.size >= 5) {
            this.cb.showToast('최대 5개 모델까지 동시 비교할 수 있습니다.');
            return;
          }
          this.selectedTargetKeys.add(k);
        }
        this.render();
      }),
    );
    scope.querySelector('#pr-ed-run-ai')?.addEventListener('click', () => void this.runAiEvaluation());
    scope.querySelector('#pr-ed-play-on')?.addEventListener('click', () => this.launchPlayOn());
  }

  private bindModalEvents(scope: HTMLElement): void {
    const closeModals = () => {
      this.presetsModalOpen = false;
      this.importModalOpen = false;
      this.render();
    };
    scope.querySelector('#pr-ed-modal-x')?.addEventListener('click', closeModals);
    scope.querySelector('#pr-ed-modal-x2')?.addEventListener('click', closeModals);
    scope.querySelector('#pr-ed-modal-close-bg')?.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).id === 'pr-ed-modal-close-bg') closeModals();
    });
    scope.querySelector('#pr-ed-draft-save-now')?.addEventListener('click', () => {
      this.persistDraftNow(true);
      this.recordCurrentScenario('auto');
      this.cb.showToast('현재 국면과 복기 결과를 기록에 저장했어요.');
      this.render();
    });
    scope.querySelector('#pr-ed-draft-resume')?.addEventListener('click', () => {
      const d = loadScenarioDraft();
      if (d) this.resumeFromDraft(d);
    });
    scope.querySelector('#pr-ed-draft-clear')?.addEventListener('click', () => {
      clearScenarioDraft();
      this.resumeDraftBanner = null;
      this.cb.showToast('임시저장 데이터를 삭제했어요.');
      this.render();
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-mtab]').forEach((b) =>
      b.addEventListener('click', () => {
        const t = b.dataset.edMtab === 'saved' ? 'saved' : 'history';
        if (this.presetsModalTab === t) return;
        this.presetsModalTab = t;
        this.render();
      }),
    );
    scope.querySelector('#pr-ed-histrec-clear')?.addEventListener('click', () => {
      clearScenarioHistory();
      this.activeSessionHistoryId = null;
      this.cb.showToast('제작 기록을 모두 삭제했어요.');
      this.render();
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-histrec-review]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listScenarioHistory().find((x) => x.id === b.dataset.edHistrecReview);
        if (!found) return;
        this.openStoredScenario(found, { fromHistory: true, openResultTab: true, closeModal: true });
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-histrec-load]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listScenarioHistory().find((x) => x.id === b.dataset.edHistrecLoad);
        if (!found) return;
        this.openStoredScenario(found, { fromHistory: true, openResultTab: false, closeModal: true });
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-histrec-pin]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listScenarioHistory().find((x) => x.id === b.dataset.edHistrecPin);
        if (!found) return;
        const saved = saveScenarioPreset(found.title, found.snapshot, undefined, found.aiState ?? null);
        this.presetsModalTab = 'saved';
        this.cb.showToast(`내 저장 국면에 저장했어요: ${saved.title}`);
        this.render();
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-histrec-del]').forEach((b) =>
      b.addEventListener('click', () => {
        deleteScenarioHistory(b.dataset.edHistrecDel!);
        this.render();
      }),
    );
    scope.querySelector('#pr-ed-preset-save')?.addEventListener('click', () => {
      const inp = scope.querySelector<HTMLInputElement>('#pr-ed-preset-title');
      const saved = saveScenarioPreset(inp?.value || '', this.snapshot, undefined, this.buildCurrentAiState());
      this.presetsModalTab = 'saved';
      this.cb.showToast(`국면을 저장했어요: ${saved.title}`);
      this.render();
    });
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-preset-review]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listSavedScenarios().find((x) => x.id === b.dataset.edPresetReview);
        if (!found) return;
        this.openStoredScenario(found, { fromHistory: false, openResultTab: true, closeModal: true });
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-preset-load]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listSavedScenarios().find((x) => x.id === b.dataset.edPresetLoad);
        if (!found) return;
        this.openStoredScenario(found, { fromHistory: false, openResultTab: false, closeModal: true });
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-preset-rename]').forEach((b) =>
      b.addEventListener('click', () => {
        const found = listSavedScenarios().find((x) => x.id === b.dataset.edPresetRename);
        if (!found) return;
        const nextName = window.prompt('새 국면 제목을 입력하세요.', found.title);
        if (nextName && nextName.trim()) {
          renameScenarioPreset(found.id, nextName.trim());
          this.cb.showToast(`이름 변경됨: ${nextName.trim()}`);
          this.render();
        }
      }),
    );
    scope.querySelectorAll<HTMLButtonElement>('[data-ed-preset-del]').forEach((b) =>
      b.addEventListener('click', () => {
        deleteScenarioPreset(b.dataset.edPresetDel!);
        this.render();
      }),
    );
    scope.querySelector('#pr-ed-import-submit')?.addEventListener('click', () => {
      const rawTxt = scope.querySelector<HTMLTextAreaElement>('#pr-ed-import-text')?.value.trim() || '';
      if (!rawTxt) return;
      const txt = unwrapTenhouUrlInput(rawTxt);
      try {
        const parsed = parseMjaiJsonlText(txt, 'imported.jsonl');
        const rnd = parsed.rounds[0];
        if (!rnd || !rnd.events.length) throw new Error('유효한 국 이벤트를 찾을 수 없습니다.');
        const seat = parsed.preferred_seat ?? 0;
        let stepIdx = rnd.events.length;
        for (let i = rnd.events.length - 1; i >= 1; i--) {
          if (rnd.events[i].type === 'tsumo' && Number(rnd.events[i].actor ?? -1) === seat) {
            stepIdx = i + 1;
            break;
          }
        }
        this.importModalOpen = false;
        this.importTextDraft = '';
        this.loadFromEvents({
          mode: parsed.mode,
          roundType: (parsed.round_type === 1 || parsed.round_type === 2 ? parsed.round_type : 3) as 1 | 2 | 3,
          events: rnd.events,
          stepIdx,
          heroSeat: seat,
          seatNames: parsed.seats.map((x) => x.nickname),
          sourceLabel: '가져온 패보',
        });
        this.cb.showToast('패보 국면을 불러왔습니다.');
      } catch (err) {
        this.cb.showToast(`가져오기 실패: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
}
