/**
 * Real-time Live AI Match (`AI 대국`) lobby + tabletop UI.
 * Reuses paipu-review's proven Review Viewer tabletop geometry (`.rv-room`,
 * `.rv-table-stage`, `.rv-board` 700x610 pinwheel rivers, `.rv-center-box`,
 * `.rv-self-bar`, `.rv-side-col`) with live trainer & assist overlays.
 */

import type { GameMode, MjaiEvent, StoredModelMeta } from '../engines/types.ts';
import {
  getAndroidAppInfo,
  getDesktopPlatformLabel,
  isAndroidNativeApp,
  isDesktopNativeApp,
  isMobileDevice,
  isNativeApp,
  saveTextDownloadFile,
  setNativePlayFullscreen,
} from '../native/androidBridge.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';
import { LiveAiPool, type HumanCoachEval, type LiveAiOption } from '../play/liveAiPool.ts';
import {
  logLiveDiag,
  startLiveDiagSession,
  type LiveDiagStateSnap,
} from '../play/liveDiagLog.ts';
import {
  extractImageDominantColor,
  openCustomMatLibraryModal,
  openMatImageCropperModal,
} from './matImageCropper.ts';
import {
  addCustomMatImage,
  getSelectedCustomMatId,
  listCustomMatImages,
  setSelectedCustomMatId,
  updateCustomMatImage,
  type LocalCustomMatItem,
} from '../storage/customMatLibrary.ts';
import { playAudio } from '../play/playAudio.ts';
import {
  TABLE_MAT_THEMES,
  TILE_BACK_THEMES,
  Table3DCanvasRenderer,
  compute3DSelfHandLayout,
  getBorderless3DTileUrl,
  getHandSlotWorldPos,
  getRiverTileWorldPos,
  preloadAll3DTileTextures,
  resolve2DTableSurround,
  resolveMatTheme,
  resolveTileBackTheme,
  runHoraPondFx2DCanvas,
  type Table3DFlightAnim,
  type Table3DHoraFx,
  type Table3DMeld,
  type Table3DMeldSlam,
  type Table3DRiichiStickAnim,
  type Table3DSeatState,
  type Table3DSnapshot,
  type Table3DTedashiSlide,
  type TableMatThemeId,
  type TileBackThemeId,
} from '../play/table3dCanvas.ts';
import { readStoredBookmarks, saveStoredBookmarks, type StoredBookmark } from '../storage/bookmarks.ts';
import {
  clearLiveMatchCheckpoint,
  decodeCheckpointCompletedRounds,
  decodeLiveMatchToJsonl,
  decodeLiveMatchToParsedPaipu,
  deleteLiveMatchRecord,
  listLiveMatchSummaries,
  loadLiveMatchCheckpoint,
  loadLiveMatchRecord,
  saveLiveMatchCheckpoint,
  saveLiveMatchRecord,
  type LiveMatchCheckpoint,
  type LiveMatchSummary,
} from '../storage/liveMatchHistory.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';
import {
  computeHorizontalScrollTarget,
  formatPrismLabel,
  isPrismV3LegacyVersion,
  isPrismV4Version,
  prismVersionSortRank,
} from './uiUtils.ts';
import {
  KIND_TO_STR,
  RiichiLiveGame,
  indicatorToDoraTile,
  isRedTile,
  tileKind,
  type HandWaitAnalysis,
  type LiveGameSnapshot,
  type LiveLegalAction,
  type LiveMeld,
  type LiveSeatConfig,
  type MatchLength,
  type RoundSettlement,
} from '../play/riichiGame.ts';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tileNorm(tile: string): string {
  if (tile === '5mr') return '0m';
  if (tile === '5pr') return '0p';
  if (tile === '5sr') return '0s';
  return tile;
}

function renderViewerTile(
  tile: string,
  size: 'rv' | 'opp' | 'hd' | 'ml' | 'sm' | 'dora' | 'vs' = 'rv',
  extraCls = '',
  dataAttrs = '',
  titleOverride?: string,
  use3dBorderless = false,
): string {
  if (tile === 'back') {
    return `<span class="mj-tile-svg ${size} is-back ${extraCls}"${dataAttrs}><span class="mj-back-face"></span></span>`;
  }
  const norm = tileNorm(tile);
  const titleTxt = titleOverride ?? tile;
  const cached3d = use3dBorderless ? getBorderless3DTileUrl(norm) : null;
  const src = cached3d || `/portal/tiles/${encodeURIComponent(norm)}.svg`;
  const codeAttr = use3dBorderless && !cached3d ? ` data-tile-code="${esc(norm)}"` : '';
  const imgDim = size === 'hd' ? 'width="240" height="320"' : 'width="45" height="60"';
  return `<span class="mj-tile-svg ${size} ${extraCls}"${dataAttrs} title="${esc(titleTxt)}"><img class="mj-tile-img"${codeAttr} src="${src}" alt="${esc(tile)}" ${imgDim} decoding="sync" draggable="false" /></span>`;
}

function tileNameKo(tile: string): string {
  const s = String(tile || '').trim();
  const honor: Record<string, string> = {
    E: '동',
    S: '남',
    W: '서',
    N: '북',
    P: '백',
    F: '발',
    C: '중',
  };
  if (honor[s]) return honor[s];
  const m = s.match(/^([0-9])([mps])(r?)$/);
  if (!m) return s;
  const suitKo = m[2] === 'm' ? '만' : m[2] === 'p' ? '통' : '삭';
  const isRed = m[1] === '0' || m[3] === 'r';
  const num = m[1] === '0' ? '5' : m[1];
  return `${isRed ? '적' : ''}${num}${suitKo}`;
}

function doraIndicatorTitle(ind: string, mode: GameMode, prefix = '도라표시패'): string {
  const actual = indicatorToDoraTile(ind, mode);
  return `${prefix}: ${tileNameKo(ind)} → 실제 도라: ${tileNameKo(actual)}`;
}

/**
 * Dynamically size player's hand tiles (`--hd-w`) and open melds (`--ml-w`)
 * so 14 tiles + melds + left controls always fit on one clean horizontal row
 * even on narrow mobile or split-window viewports.
 */
export function computeHandTileWidths(
  containerWidth: number,
  leftCtrlWidth: number,
  handCount: number,
  melds: ReadonlyArray<Pick<LiveMeld, 'type'>>,
  kitaCount: number,
  hasDrawn: boolean,
  maxTileWidth = 46,
  flushTiles = false,
): { hdW: number; mlW: number; compact: boolean } {
  const safeW = Math.max(240, containerWidth);
  let meldUnits = 0;
  for (const m of melds) {
    if (m.type === 'ankan') meldUnits += 4 * 0.78;
    else if (m.type === 'daiminkan') meldUnits += 3 * 0.78 + 1.04;
    else meldUnits += 2 * 0.78 + 1.04;
  }
  if (kitaCount > 0) meldUnits += 1.25;
  const totalUnits = Math.max(1, handCount + meldUnits + (hasDrawn ? (flushTiles ? 0.12 : 0.22) : 0));

  const isNarrow = safeW <= 560;
  const hPad = flushTiles ? (isNarrow ? 6 : 12) : (isNarrow ? 10 : 16);
  const rowGaps =
    (leftCtrlWidth > 0 ? (isNarrow ? 5 : 8) : 0) +
    (meldUnits > 0 ? (isNarrow ? 5 : 8) : 0) +
    Math.max(0, melds.length - 1) * (isNarrow ? 4 : 6);
  const tileGaps = flushTiles
    ? melds.length * 2 - Math.max(0, handCount - 2) * 0.5
    : Math.max(0, handCount - 1) * (isNarrow ? 1 : 2) + melds.length * 2;
  const avail = Math.max(140, safeW - hPad - leftCtrlWidth - rowGaps - tileGaps);
  const capW = Math.max(20, Math.min(92, Math.floor(maxTileWidth)));
  const hdW = Math.max(15, Math.min(capW, Math.floor(avail / totalUnits)));
  const mlW = Math.max(13, Math.min(Math.round(capW * 0.78), Math.round(hdW * 0.78)));
  return { hdW, mlW, compact: hdW <= 28 };
}

export function computeActionButtonProb(
  candidates: ReadonlyArray<{ action: string; prob: number }> | undefined,
  opts: {
    exact?: string;
    group?: 'chi' | 'pon' | 'riichi' | 'kan' | 'ankan' | 'kakan' | 'daiminkan' | 'kita' | 'tsumo' | 'ron' | 'pass';
  },
): { prob: number; isBest: boolean } | null {
  if (!candidates || candidates.length === 0) return null;
  const bestAct = (candidates[0].action || '').trim();
  const isPassStr = (s: string) => s === 'skip' || s === 'pass' || s === 'none';

  const matchesGroup = (raw: string, grp: NonNullable<typeof opts.group>): boolean => {
    const s = raw.trim();
    if (grp === 'pass') return isPassStr(s);
    if (grp === 'tsumo') return s === 'tsumo' || s === 'hora';
    if (grp === 'ron') return s === 'ron' || s === 'hora';
    if (grp === 'riichi') return s === 'riichi' || s === 'reach_dahai' || s.startsWith('riichi:');
    if (grp === 'chi') return s === 'chi' || s.startsWith('chi:');
    if (grp === 'pon') return s === 'pon' || s.startsWith('pon:');
    if (grp === 'kan') {
      return (
        s === 'ankan' ||
        s.startsWith('ankan:') ||
        s === 'kakan' ||
        s.startsWith('kakan:') ||
        s === 'daiminkan' ||
        s.startsWith('daiminkan:') ||
        s.startsWith('kan:')
      );
    }
    if (grp === 'ankan') return s === 'ankan' || s.startsWith('ankan:');
    if (grp === 'kakan') return s === 'kakan' || s.startsWith('kakan:');
    if (grp === 'daiminkan') return s === 'daiminkan' || s.startsWith('daiminkan:') || s.startsWith('kan:');
    if (grp === 'kita') return s === 'kita' || s === 'nukidora';
    return false;
  };

  if (opts.exact) {
    const want = opts.exact.trim();
    const matchFn = (raw: string): boolean => {
      const s = raw.trim();
      if (s === want) return true;
      if (isPassStr(want) && isPassStr(s)) return true;
      if ((want === 'tsumo' || want === 'ron') && s === 'hora') return true;
      if (want === 'kita' && s === 'nukidora') return true;
      if (want.startsWith('daiminkan:') && s === `kan:${want.slice(10)}`) return true;
      return false;
    };
    let prob = 0;
    for (const c of candidates) {
      if (matchFn(c.action || '')) prob += Number(c.prob || 0);
    }
    return { prob: Math.max(0, Math.min(1, prob)), isBest: matchFn(bestAct) };
  }

  if (opts.group) {
    let prob = 0;
    for (const c of candidates) {
      if (matchesGroup(c.action || '', opts.group)) prob += Number(c.prob || 0);
    }
    return { prob: Math.max(0, Math.min(1, prob)), isBest: matchesGroup(bestAct, opts.group) };
  }
  return null;
}

/**
 * Pure, testable Mahjong meld renderer matching official riichi conventions:
 * - Chi: called tile always on left, rotated sideways (`is-side`)
 * - Pon: called tile rotated sideways at left (상가), center (대면), or right (하가)
 * - Daiminkan: called tile rotated sideways at left (상가), center (대면), or right (하가)
 * - Kakan (소명깡): added 4th tile stacked horizontally on top of the sideways pon tile (`.rv-kakan-stack`)
 * - Ankan: [back, face, face, back]
 */
export function renderMeldBlockHtml(
  meld: LiveMeld,
  ownerSeat: number,
  players: 3 | 4,
  size: 'opp' | 'ml' | 'sm',
  opts: { assistHighlight?: boolean; doraKinds?: Set<number>; hiKind?: number } = {},
): string {
  const assist = Boolean(opts.assistHighlight);
  const doraKinds = opts.doraKinds ?? new Set<number>();
  const hiKind = opts.hiKind ?? -1;

  const makeTile = (t: string, isSide = false) => {
    if (t === 'back') return renderViewerTile('back', size);
    const k = tileKind(t);
    const isDora = assist && (doraKinds.has(k) || isRedTile(t));
    const isSame = assist && hiKind >= 0 && k === hiKind;
    const cls = [isSide ? 'is-side' : '', isDora ? 'is-dora-glow' : '', isSame ? 'is-play-same-hi' : '']
      .filter(Boolean)
      .join(' ');
    return renderViewerTile(t, size, cls, ` data-tile-kind="${k}"`);
  };

  // Relative source position: 'left' (상가), 'mid' (대면), 'right' (하가)
  let dir: 'left' | 'mid' | 'right' = 'left';
  if (meld.type === 'chi') {
    dir = 'left';
  } else if (typeof meld.from === 'number') {
    const rel = (meld.from - ownerSeat + players) % players;
    if (rel === 1) dir = 'right';
    else if (players === 4 && rel === 2) dir = 'mid';
    else dir = 'left';
  }

  if (meld.type === 'ankan') {
    const ts = meld.tiles.length >= 4 ? meld.tiles : [...meld.tiles, ...meld.tiles].slice(0, 4);
    const html = [makeTile('back'), makeTile(ts[1]), makeTile(ts[2]), makeTile('back')].join('');
    return `<span class="rv-meld-group" data-meld-type="ankan" data-meld-dir="self">${html}</span>`;
  }

  const called = meld.called ?? meld.tiles[0] ?? '1m';

  if (meld.type === 'kakan') {
    const remaining = [...meld.tiles];
    const removeOne = (target: string) => {
      const idx = remaining.indexOf(target);
      if (idx >= 0) return remaining.splice(idx, 1)[0];
      const byK = remaining.findIndex((x) => tileKind(x) === tileKind(target));
      return byK >= 0 ? remaining.splice(byK, 1)[0] : target;
    };
    const calledTile = removeOne(called);
    const addedTile = removeOne(meld.addedTile ?? remaining[remaining.length - 1] ?? calledTile);
    const others = remaining.slice(0, 2);
    const kakanStack = `<span class="rv-kakan-stack" data-kakan-dir="${dir}">${makeTile(addedTile, true)}${makeTile(calledTile, true)}</span>`;
    let parts: string[];
    if (dir === 'left') parts = [kakanStack, ...others.map((t) => makeTile(t))];
    else if (dir === 'mid') parts = [makeTile(others[0] ?? calledTile), kakanStack, makeTile(others[1] ?? calledTile)];
    else parts = [...others.map((t) => makeTile(t)), kakanStack];
    return `<span class="rv-meld-group is-kakan-group" data-meld-type="kakan" data-meld-dir="${dir}">${parts.join('')}</span>`;
  }

  // chi / pon / daiminkan
  const others = [...meld.tiles];
  const ci = others.indexOf(called);
  if (ci >= 0) others.splice(ci, 1);
  else others.shift();

  const sideHtml = makeTile(called, true);
  const upHtml = others.map((t) => makeTile(t));

  let ordered: string[];
  if (meld.type === 'chi' || dir === 'left') {
    ordered = [sideHtml, ...upHtml];
  } else if (dir === 'mid') {
    ordered = [upHtml[0] ?? '', sideHtml, ...upHtml.slice(1)];
  } else {
    ordered = [...upHtml, sideHtml];
  }
  return `<span class="rv-meld-group" data-meld-type="${meld.type}" data-meld-dir="${dir}">${ordered.join('')}</span>`;
}

const COMPASS_WIND = ['東', '南', '西', '北'];
const BAKAZE_KO: Record<string, string> = { E: '동', S: '남', W: '서', N: '북' };

const MIAI_BOT_NAMES: Record<string, string> = {
  B: 'Miai B · 균형',
  A: 'Miai A · 1위 지향',
  C: 'Miai C · 라스 회피',
  H: 'Miai H · 대인',
};

/**
 * Computes the target horizontal `scrollLeft` for a scrollable model-chip strip
 * so that the active chip stays comfortably visible without scrolling the outer page.
 */
export function computeChipScrollLeft(
  rowScrollLeft: number,
  rowClientWidth: number,
  rowScrollWidth: number,
  chipLeftInRow: number,
  chipWidth: number,
  pad = 18,
): number {
  return computeHorizontalScrollTarget(
    rowScrollLeft,
    rowClientWidth,
    rowScrollWidth,
    chipLeftInRow,
    chipWidth,
    pad,
  );
}

/**
 * Resolves the 0-based index of the sideways (called) tile in a meld block
 * matching official riichi mahjong conventions for both 4P and 3P:
 * - Chi: always 0 (leftmost)
 * - Pon / Daiminkan / Kakan:
 *   - From 하가 (shimocha, rel === 1): `uprightCount` (rightmost)
 *   - From 대면 (toimen, 4P only, rel === 2): 1 (middle)
 *   - From 상가 (kamicha, rel === 3 in 4P / rel === 2 in 3P): 0 (leftmost)
 */
export function resolveMeldSideIndex(
  type: LiveMeld['type'],
  ownerSeat: number,
  fromSeat: number | undefined,
  players: 3 | 4,
  uprightCount: number,
): number {
  if (type === 'chi') return 0;
  if (type === 'ankan') return -1;
  if (typeof fromSeat !== 'number' || Number.isNaN(fromSeat)) return 0;
  const pnum = players === 3 ? 3 : 4;
  const rel = ((fromSeat - ownerSeat) % pnum + pnum) % pnum;
  if (rel === 1) return Math.max(0, uprightCount);
  if (pnum === 4 && rel === 2) return uprightCount >= 1 ? 1 : 0;
  return 0;
}

/**
 * Resolves the active tenpai wait analysis for the floating `? 대기패` button.
 * Returns `null` when the player is NOT in tenpai (so the button stays hidden until tenpai!).
 */
export function resolveTenpaiWaitDockInfo(opts: {
  isHumanOwnTurn: boolean;
  activeTileHint: string | null;
  drawnTile: string | null;
  waitAnalysisMap: ReadonlyMap<string, HandWaitAnalysis>;
  currentWaitAnalysis: HandWaitAnalysis | null;
}): HandWaitAnalysis | null {
  const { isHumanOwnTurn, activeTileHint, drawnTile, waitAnalysisMap, currentWaitAnalysis } = opts;
  if (!isHumanOwnTurn) {
    return currentWaitAnalysis && currentWaitAnalysis.waits.length > 0 ? currentWaitAnalysis : null;
  }
  if (activeTileHint) {
    const hovered = waitAnalysisMap.get(activeTileHint) ?? null;
    if (hovered && hovered.waits.length > 0) return hovered;
  }
  if (drawnTile) {
    const preDrawTenpai = waitAnalysisMap.get(drawnTile) ?? null;
    if (preDrawTenpai && preDrawTenpai.waits.length > 0) return preDrawTenpai;
  }
  return null;
}

/**
 * Resolves the 3D end-of-round hand reveal state for a seat:
 * - Hora winner -> face-up open hand (+ tsumo winning tile slam)
 * - Exhaustive draw Tenpai -> face-up open hand
 * - Exhaustive draw Noten -> face-down folded hand (`revealFaceDown: true`)
 */
export function resolve3DSeatRevealState(opts: {
  isRoundEnd: boolean;
  revealStage: 'none' | 'hora_reveal' | 'ryukyoku_reveal' | 'dialog';
  settlement: RoundSettlement | null;
  seat: number;
  hand: ReadonlyArray<string>;
}): {
  revealHand: string[] | null;
  revealFaceDown: boolean;
  revealWinTile: string | null;
  revealIsTsumo: boolean;
  shouldAnimate: boolean;
} {
  const { isRoundEnd, revealStage, settlement, seat, hand } = opts;
  if (!isRoundEnd || !settlement) {
    return { revealHand: null, revealFaceDown: false, revealWinTile: null, revealIsTsumo: false, shouldAnimate: false };
  }
  const winnerEntry = settlement.winners?.find((w) => w.seat === seat);
  if (winnerEntry) {
    return {
      revealHand: [...winnerEntry.hand13],
      revealFaceDown: false,
      revealWinTile: winnerEntry.isTsumo ? winnerEntry.winTile : null,
      revealIsTsumo: winnerEntry.isTsumo,
      shouldAnimate: true,
    };
  }
  if (revealStage !== 'none' && settlement.kind === 'ryukyoku') {
    const isExhaustive = (settlement.reason || '').includes('황패') || Boolean(settlement.tenpaiReveals);
    if (settlement.tenpaiSeats?.includes(seat)) {
      return {
        revealHand: [...hand],
        revealFaceDown: false,
        revealWinTile: null,
        revealIsTsumo: false,
        shouldAnimate: true,
      };
    }
    if (isExhaustive && hand.length > 0) {
      return {
        revealHand: Array.from({ length: hand.length }, () => 'back'),
        revealFaceDown: true,
        revealWinTile: null,
        revealIsTsumo: false,
        shouldAnimate: true,
      };
    }
  }
  return { revealHand: null, revealFaceDown: false, revealWinTile: null, revealIsTsumo: false, shouldAnimate: false };
}

export interface ActionVisualContext {
  calledTile?: string;
  calledFrom?: number;
  ownerSeat?: number;
  players?: 3 | 4;
  showKanType?: boolean;
  existingMelds?: ReadonlyArray<LiveMeld>;
}

export function renderActionVisualHtml(act: string, ctx?: ActionVisualContext): string {
  const s = String(act || '').trim();
  if (!s) return '<span>-</span>';
  if (s === 'skip' || s === 'pass' || s === 'none') return '<span>패스</span>';
  if (s === 'tsumo') return '<span>쯔모</span>';
  if (s === 'ron') return '<span>론</span>';
  if (s === 'kita' || s === 'nukidora') return '<span>북빼기</span>';
  if (s === 'kyushu') return '<span>구종구패</span>';
  if (s === 'riichi' || s === 'reach') return '<span class="pr-play-act-tag is-riichi">리치</span>';
  if (s.startsWith('riichi:') || s.startsWith('reach:')) {
    const t = s.startsWith('riichi:') ? s.slice(7) : s.slice(6);
    return `${renderViewerTile(t, 'sm', '', '', `리치 ${tileNameKo(t)}`)}<span class="pr-play-act-tag is-riichi">리치</span>`;
  }
  const splitTiles = (raw: string) =>
    Array.from(raw.matchAll(/(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])/g), (m) => m[0]);
  const owner = ctx?.ownerSeat ?? 0;
  const players: 3 | 4 = ctx?.players ?? 4;
  const kamicha = (owner + players - 1) % players;

  if (s.startsWith('chi:')) {
    const consumed = splitTiles(s.slice(4));
    let called = ctx?.calledTile;
    if (!called && consumed.length === 2) {
      const k1 = tileKind(consumed[0]);
      const k2 = tileKind(consumed[1]);
      if (k1 >= 0 && k2 >= 0 && Math.floor(k1 / 9) === Math.floor(k2 / 9) && Math.abs(k1 - k2) === 2) {
        called = KIND_TO_STR[Math.min(k1, k2) + 1];
      }
    }
    if (called && consumed.length >= 2) {
      const block = renderMeldBlockHtml(
        { type: 'chi', tiles: [called, ...consumed], called, consumed, from: kamicha, open: true },
        owner,
        players,
        'sm',
      );
      return `<span class="pr-play-act-meld" title="치 (${consumed.join(' ')})">${block}</span>`;
    }
    return `<span>치</span>${consumed.map((t) => renderViewerTile(t, 'sm', '', '', tileNameKo(t))).join('')}`;
  }
  if (s.startsWith('pon:')) {
    const consumed = splitTiles(s.slice(4));
    const called = ctx?.calledTile || consumed[0];
    if (called && consumed.length >= 2) {
      const from = ctx?.calledFrom ?? kamicha;
      const block = renderMeldBlockHtml(
        { type: 'pon', tiles: [called, ...consumed.slice(0, 2)], called, consumed: consumed.slice(0, 2), from, open: true },
        owner,
        players,
        'sm',
      );
      return `<span class="pr-play-act-meld" title="퐁">${block}</span>`;
    }
    return `<span>퐁</span>${consumed.map((t) => renderViewerTile(t, 'sm', '', '', tileNameKo(t))).join('')}`;
  }
  if (s.startsWith('ankan:')) {
    const ts = splitTiles(s.slice(6));
    const base = ts[0];
    if (base) {
      const block = renderMeldBlockHtml(
        { type: 'ankan', tiles: [base, base, base, base], open: false },
        owner,
        players,
        'sm',
      );
      const tag = ctx?.showKanType ? '<span class="pr-play-act-tag">안깡</span>' : '';
      return `<span class="pr-play-act-meld" title="안깡">${tag}${block}</span>`;
    }
    return '<span>안깡</span>';
  }
  if (s.startsWith('kakan:')) {
    const ts = splitTiles(s.slice(6));
    const added = ts[0];
    if (added) {
      const matchPon = ctx?.existingMelds?.find(
        (m) => (m.type === 'pon' || m.type === 'kakan') && tileKind(m.called ?? m.tiles[0] ?? '') === tileKind(added),
      );
      const from = typeof matchPon?.from === 'number' ? matchPon.from : kamicha;
      const called = matchPon?.called || added;
      const baseTiles =
        matchPon && matchPon.tiles.length >= 3
          ? [...matchPon.tiles.slice(0, 3), added]
          : [called, added, added, added];
      const block = renderMeldBlockHtml(
        { type: 'kakan', tiles: baseTiles, called, addedTile: added, from, open: true },
        owner,
        players,
        'sm',
      );
      const tag = ctx?.showKanType ? '<span class="pr-play-act-tag">가깡</span>' : '';
      return `<span class="pr-play-act-meld" title="가깡">${tag}${block}</span>`;
    }
    return '<span>가깡</span>';
  }
  if (s.startsWith('kan:') || s.startsWith('daiminkan:')) {
    const ts = splitTiles(s.split(':')[1] || '');
    const called = ctx?.calledTile || ts[0];
    if (called) {
      const from = ctx?.calledFrom ?? kamicha;
      const block = renderMeldBlockHtml(
        { type: 'daiminkan', tiles: [called, called, called, called], called, from, open: true },
        owner,
        players,
        'sm',
      );
      const tag = ctx?.showKanType ? '<span class="pr-play-act-tag">대명깡</span>' : '';
      return `<span class="pr-play-act-meld" title="깡">${tag}${block}</span>`;
    }
    return '<span>깡</span>';
  }
  if (/^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(s)) {
    return renderViewerTile(s, 'sm', '', '', tileNameKo(s));
  }
  return `<span>${esc(s)}</span>`;
}

export type CallPickerKind = 'chi' | 'pon' | 'kan' | null;

/**
 * Pure, testable builder for the live action bar buttons (치/퐁/깡/리치/론/쯔모/패스),
 * supporting single-click expansion into visual block pickers (`치`, `퐁`, unified `깡`
 * across 안깡/가깡/대명깡) where all other buttons hide and `취소` restores the top-level row.
 */
export function renderCallActionBarHtml(opts: {
  humanLegal: ReadonlyArray<LiveLegalAction>;
  isActive: boolean;
  riichiSelectMode: boolean;
  callPickerKind: CallPickerKind;
  ctx: ActionVisualContext;
  actCands?: ReadonlyArray<{ action: string; prob: number }>;
}): string {
  const { humanLegal, isActive, riichiSelectMode, callPickerKind, ctx, actCands } = opts;

  const renderActBtn = (b: {
    cls: string;
    labelHtml: string;
    id?: string;
    exact?: string;
    pick?: 'chi' | 'pon' | 'kan';
    probGroup?: 'chi' | 'pon' | 'riichi' | 'kan' | 'ankan' | 'kakan' | 'daiminkan' | 'kita' | 'tsumo' | 'ron' | 'pass';
  }) => {
    const info =
      actCands && (b.exact || b.probGroup)
        ? computeActionButtonProb(actCands, { exact: b.exact, group: b.probGroup })
        : null;
    const pct = info ? Math.round(info.prob * 100) : 0;
    const pctTxt = info ? (info.prob > 0 && info.prob < 0.01 ? '<1%' : `${pct}%`) : '';
    const aiBarHtml = info
      ? `<span class="pr-play-act-ai${info.isBest ? ' is-best' : ''}"><span class="pr-play-act-ai-pct">${pctTxt}</span><span class="pr-play-act-ai-track"><span class="pr-play-act-ai-fill" style="width:${pct}%"></span></span></span>`
      : '';
    const attrs = [
      b.id ? `id="${esc(b.id)}"` : '',
      b.exact ? `data-play-exact="${esc(b.exact)}"` : '',
      b.pick ? `data-play-pick="${esc(b.pick)}"` : '',
      b.probGroup ? `data-play-prob-group="${esc(b.probGroup)}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<button type="button" class="pr-play-act-btn ${b.cls}${info ? ' has-ai' : ''}${info?.isBest ? ' is-ai-best' : ''}" ${attrs}>${aiBarHtml}<span class="pr-play-act-lbl">${b.labelHtml}</span></button>`;
  };

  const actionBtns: string[] = [];
  if (riichiSelectMode) {
    actionBtns.push(
      `<span class="pr-play-prompt-txt">리치 선언할 타패를 선택하세요</span>`,
      `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub"><span class="pr-play-act-lbl">취소</span></button>`,
    );
    return actionBtns.join('');
  }

  if (callPickerKind) {
    const variants =
      callPickerKind === 'kan'
        ? humanLegal.filter((a) => a.kind === 'daiminkan' || a.kind === 'ankan' || a.kind === 'kakan')
        : humanLegal.filter((a) => a.kind === callPickerKind);
    const pickCtx: ActionVisualContext = {
      ...ctx,
      showKanType: callPickerKind === 'kan',
    };
    const pickSemCls =
      callPickerKind === 'chi'
        ? 'is-chi'
        : callPickerKind === 'pon'
          ? 'is-pon'
          : 'is-kan';
    for (const v of variants) {
      const preview = renderActionVisualHtml(v.actionStr, pickCtx);
      actionBtns.push(
        renderActBtn({
          cls: `is-call ${pickSemCls} is-picker`,
          labelHtml: preview,
          exact: v.actionStr,
        }),
      );
    }
    actionBtns.push(
      `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub"><span class="pr-play-act-lbl">취소</span></button>`,
    );
    return actionBtns.join('');
  }

  if (!isActive) return '';

  const tsumo = humanLegal.find((a) => a.kind === 'tsumo');
  const ron = humanLegal.find((a) => a.kind === 'ron');
  const riichis = humanLegal.filter((a) => a.kind === 'riichi');
  const chis = humanLegal.filter((a) => a.kind === 'chi');
  const pons = humanLegal.filter((a) => a.kind === 'pon');
  const kans = humanLegal.filter(
    (a) => a.kind === 'daiminkan' || a.kind === 'ankan' || a.kind === 'kakan',
  );
  const kita = humanLegal.find((a) => a.kind === 'kita');
  const kyushu = humanLegal.find((a) => a.kind === 'kyushu');
  const pass = humanLegal.find((a) => a.kind === 'pass');

  if (tsumo) actionBtns.push(renderActBtn({ cls: 'is-win', labelHtml: '쯔모', exact: 'tsumo', probGroup: 'tsumo' }));
  if (ron) actionBtns.push(renderActBtn({ cls: 'is-win', labelHtml: '론', exact: 'ron', probGroup: 'ron' }));
  if (riichis.length) actionBtns.push(renderActBtn({ cls: 'is-riichi', labelHtml: '리치', id: 'pr-play-btn-riichi', probGroup: 'riichi' }));
  if (chis.length === 1) {
    const singleChiPreview = renderActionVisualHtml(chis[0].actionStr, ctx);
    actionBtns.push(
      renderActBtn({
        cls: 'is-call is-chi is-picker',
        labelHtml: `<span>치</span>${singleChiPreview}`,
        exact: chis[0].actionStr,
        probGroup: 'chi',
      }),
    );
  } else if (chis.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call is-chi', labelHtml: `치 (${chis.length})`, pick: 'chi', probGroup: 'chi' }));
  }
  if (pons.length === 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call is-pon', labelHtml: '퐁', exact: pons[0].actionStr, probGroup: 'pon' }));
  } else if (pons.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call is-pon', labelHtml: `퐁 (${pons.length})`, pick: 'pon', probGroup: 'pon' }));
  }
  if (kans.length === 1) {
    const k = kans[0];
    const lbl = k.kind === 'ankan' ? '안깡' : k.kind === 'kakan' ? '가깡' : '깡';
    const grp = k.kind === 'ankan' ? 'ankan' : k.kind === 'kakan' ? 'kakan' : 'daiminkan';
    actionBtns.push(renderActBtn({ cls: 'is-call is-kan', labelHtml: lbl, exact: k.actionStr, probGroup: grp }));
  } else if (kans.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call is-kan', labelHtml: `깡 (${kans.length})`, pick: 'kan', probGroup: 'kan' }));
  }
  if (kita) actionBtns.push(renderActBtn({ cls: 'is-call is-kita', labelHtml: '북빼기', exact: 'kita', probGroup: 'kita' }));
  if (kyushu) actionBtns.push(renderActBtn({ cls: 'is-pass', labelHtml: '구종구패', exact: 'kyushu' }));
  if (pass) actionBtns.push(renderActBtn({ cls: 'is-pass', labelHtml: '패스', exact: 'skip', probGroup: 'pass' }));

  return actionBtns.join('');
}

/**
 * Pure, testable renderer for Exhaustive Draw (황패유국) settlement:
 * reveals concealed hand + open melds + waits for every tenpai player while keeping noten hands hidden.
 */
/**
 * Computes per-tile probability bars above the player's hand:
 * - Normal turn (`riichiSelectMode = false`): plain discard probs `P(dahai:tile)` (so `리치` button shows `Σ P(riichi:*)` without double-counting).
 * - Riichi discard selection (`riichiSelectMode = true`): exact raw unconditional `P(riichi:tile)` (NOT conditional/renormalized).
 */
export function buildHandTileProbMap(
  candidates: ReadonlyArray<{ action: string; prob: number }> | undefined,
  riichiSelectMode: boolean,
): { probByTile: Map<string, number>; bestTile: string } {
  const probByTile = new Map<string, number>();
  let bestTile = '';
  if (!candidates || candidates.length === 0) return { probByTile, bestTile };

  const hasTypedRiichi = candidates.some((c) => c.action.startsWith('riichi:'));
  for (const c of candidates) {
    if (riichiSelectMode) {
      if (hasTypedRiichi && !c.action.startsWith('riichi:')) continue;
    } else if (c.action.startsWith('riichi:')) {
      continue;
    }
    const tc = actionTileCode(c.action);
    if (!tc) continue;
    const prev = probByTile.get(tc) ?? 0;
    const next = prev + Number(c.prob || 0);
    probByTile.set(tc, next);
  }

  let bestP = 0;
  for (const [tc, p] of probByTile.entries()) {
    if (p > bestP) {
      bestP = p;
      bestTile = tc;
    }
  }
  return { probByTile, bestTile };
}

export function renderExhaustiveDrawSettlementHtml(
  st: Pick<RoundSettlement, 'reason' | 'tenpaiSeats' | 'tenpaiReveals'>,
  seatLabel: (seat: number) => string,
  players: 3 | 4,
  doraKinds: Set<number> = new Set(),
  humanSeat = 0,
): string {
  const reveals = st.tenpaiReveals ?? [];
  const tenpaiCnt = reveals.length || (st.tenpaiSeats?.length ?? 0);
  const subTxt =
    tenpaiCnt === 0
      ? '전원 노텐'
      : tenpaiCnt === players
        ? '전원 텐파이'
        : `${tenpaiCnt}명 텐파이`;
  const banner = `<div class="pr-play-draw-banner">${esc(st.reason || '유국')} <span class="pr-play-draw-sub">· ${subTxt}</span></div>`;
  if (!reveals.length) return banner;

  const relPosLabel = (seat: number): string => {
    if (seat === humanSeat) return '자신';
    const rel = (seat - humanSeat + players) % players;
    if (rel === 1) return '하가';
    if (players === 4 && rel === 2) return '대면';
    return '상가';
  };

  const cards = reveals
    .map((rev) => {
      const who = seatLabel(rev.seat);
      const pos = relPosLabel(rev.seat);
      const handHtml = rev.hand.map((t) => renderViewerTile(t, 'sm')).join('');
      const meldsHtml = rev.melds
        .map((m) => renderMeldBlockHtml(m, rev.seat, players, 'sm', { assistHighlight: false, doraKinds }))
        .join('');
      const waitsHtml = rev.waits
        .map((k) => renderViewerTile(KIND_TO_STR[k], 'sm'))
        .join('');
      const deltaTxt = rev.delta > 0 ? `+${rev.delta.toLocaleString()}` : rev.delta < 0 ? rev.delta.toLocaleString() : '±0';
      return `
        <div class="pr-play-win-card is-tenpai-reveal" data-tenpai-seat="${rev.seat}">
          <div class="pr-play-win-head">
            <strong><span class="pr-play-pos-tag">${esc(pos)}</span> ${esc(who)} · <span class="pr-play-tp-tag">텐파이</span></strong>
            <span class="pr-play-win-pts">${deltaTxt}</span>
          </div>
          <div class="pr-play-win-hand">
            <span class="pr-play-win-conc">${handHtml}</span>${meldsHtml ? `<span class="pr-play-win-melds">${meldsHtml}</span>` : ''}
          </div>
          ${waitsHtml ? `<div class="pr-play-draw-waits"><span>대기패</span>${waitsHtml}</div>` : ''}
        </div>
      `;
    })
    .join('');

  return `${banner}<div class="pr-play-draw-reveals">${cards}</div>`;
}

/**
 * Computes a realistic human-like AI thinking delay (in ms) for `natural` pace:
 *  - Wins (ron/tsumo) and kita: snappy & immediate (120~240ms)
 *  - Confident calls (chi/pon/kan, top prob >= 0.85): crisp (240~410ms)
 *  - Hesitant calls or close call/pass decisions: realistic pause (520~1,200ms)
 *  - Riichi tsumogiri: quick (180~310ms)
 *  - Clear discards (>= 0.90): brisk (380~580ms); medium: 680~1,080ms; tough crossroads: 1,120~1,780ms
 */
export function computeNaturalAiDelayMs(
  chosen: Pick<LiveLegalAction, 'kind' | 'tsumogiri'>,
  topCandidates: ReadonlyArray<{ action: string; prob: number }>,
  inRiichi: boolean,
  isReaction: boolean,
  randOrAfterCall: (() => number) | boolean = Math.random,
  randOpt: () => number = Math.random,
): number {
  const afterCall = typeof randOrAfterCall === 'boolean' ? randOrAfterCall : false;
  const rand = typeof randOrAfterCall === 'function' ? randOrAfterCall : randOpt;
  const jitter = (min: number, max: number) => Math.round(min + rand() * (max - min));
  const p1 = topCandidates[0]?.prob ?? 1;
  const p2 = topCandidates[1]?.prob ?? 0;
  const gap = p1 - p2;

  if (chosen.kind === 'ron' || chosen.kind === 'tsumo' || chosen.kind === 'kita') {
    return jitter(120, 240);
  }
  if (isReaction) {
    if (chosen.kind === 'pass') {
      if (p1 >= 0.85) return jitter(120, 230);
      return jitter(420, 820);
    }
    if (p1 >= 0.85) return jitter(260, 440);
    if (p1 >= 0.6) return jitter(540, 900);
    return jitter(760, 1220);
  }
  if (afterCall) {
    // Realistic human pause after calling Chi/Pon/Kan so player can clearly follow the call before discard
    if (p1 >= 0.9) return jitter(760, 1080);
    if (p1 >= 0.62 && gap >= 0.18) return jitter(960, 1380);
    return jitter(1220, 1760);
  }
  if (inRiichi && chosen.kind === 'discard') {
    return jitter(180, 310);
  }
  if (chosen.kind === 'ankan' || chosen.kind === 'kakan') {
    return p1 >= 0.85 ? jitter(260, 440) : jitter(640, 1080);
  }
  if (chosen.kind === 'riichi') {
    return p1 >= 0.85 ? jitter(360, 580) : jitter(750, 1250);
  }
  if (p1 >= 0.9) return jitter(380, 580);
  if (p1 >= 0.62 && gap >= 0.18) return jitter(680, 1080);
  return jitter(1120, 1780);
}

function actionTileCode(act: string): string {
  const s = String(act || '').trim();
  if (s.startsWith('riichi:')) return s.slice(7);
  if (/^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(s)) return s;
  return '';
}

function fmtScoreDiff(diff: number): string {
  if (diff === 0) return '±0';
  const sign = diff > 0 ? '+' : '−';
  return `${sign}${(Math.abs(diff) / 1000).toFixed(1)}k`;
}

export function filterRandomOpponentPool(
  opts: LiveAiOption[],
  mode: GameMode,
  excludeMiai: boolean,
): LiveAiOption[] {
  if (!excludeMiai) return opts;
  const modernLight = opts.filter(
    (o) =>
      (o.model.engine === 'prism' && !isPrismV3LegacyVersion(o.modelVersion, mode)) ||
      o.model.engine === 'pxr',
  );
  if (modernLight.length > 0) return modernLight;
  const nonMiai = opts.filter((o) => o.model.engine !== 'miai');
  return nonMiai.length > 0 ? nonMiai : opts;
}

export function buildLiveAiOptions(models: StoredModelMeta[], mode: GameMode): LiveAiOption[] {
  const out: LiveAiOption[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (m.mode !== mode) continue;
    if (m.engine === 'prism') {
      const key = `${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const isLeg = isPrismV3LegacyVersion(m.version, mode);
      const fullLbl = `${formatPrismLabel(m.version, 'full', mode)}${isLeg ? ' · 구버전' : ''}`;
      out.push({
        key,
        model: m,
        label: fullLbl,
        shortLabel: formatPrismLabel(m.version, 'play', mode),
        modelVersion: m.version,
      });
    } else if (m.engine === 'pxr') {
      const key = `${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        model: m,
        label: 'PxR',
        shortLabel: 'PxR',
        modelVersion: m.version,
      });
    } else if (m.engine === 'miai') {
      const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
      for (const b of bots) {
        const key = `${m.id}:${b}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const mv = mode === '3p' ? `miai-3p-${b.toLowerCase()}` : `miai-${b.toLowerCase()}`;
        out.push({
          key,
          model: m,
          bot: b,
          label: mode === '3p' ? `Miai 3P ${b}` : MIAI_BOT_NAMES[b] || `Miai ${b}`,
          shortLabel: `Miai ${b}`,
          modelVersion: mv,
        });
      }
    }
  }
  const miaiBotRank = (b?: string) => (b === 'B' ? 0 : b === 'C' ? 1 : b === 'A' ? 2 : b === 'H' ? 3 : 4);
  const rank = (o: LiveAiOption) => {
    if (o.model.engine === 'prism') {
      const pr = prismVersionSortRank(o.modelVersion, mode);
      return isPrismV3LegacyVersion(o.modelVersion, mode) ? 90 + pr : pr;
    }
    if (o.model.engine === 'pxr') return 20;
    if (o.model.engine === 'miai') return 30 + miaiBotRank(o.bot);
    return 50;
  };
  out.sort((a, b) => rank(a) - rank(b));
  return out;
}

export interface LivePlayReviewOpenOptions {
  modelVersions?: string[];
  autoStart?: boolean;
  midGameReturn?: boolean;
}

export interface LivePlayEditorOpenRequest {
  mode: GameMode;
  roundType: 1 | 2 | 3;
  events: MjaiEvent[];
  stepIdx: number;
  heroSeat: number;
  seatNames: string[];
  sourceLabel: string;
}

export interface LivePlayControllerCallbacks {
  getModels: () => StoredModelMeta[];
  getPlayerName: () => string;
  onGoToModels: () => void;
  onOpenPaipuForReview: (paipu: ParsedPaipu, humanSeat: number, opts?: LivePlayReviewOpenOptions) => void;
  onOpenRawPaipuViewer?: (paipu: ParsedPaipu, humanSeat: number) => void;
  onReturnToViewerFromPlayOn?: () => void;
  onOpenInEditor?: (req: LivePlayEditorOpenRequest) => void;
  showToast: (msg: string) => void;
}

const LIVE_MEMO_TAGS = ['#수비', '#리치판단', '#후로', '#패효율', '#점수상황', '#의문'] as const;

interface LiveUndoEntry {
  snapshot: LiveGameSnapshot;
  completedCount: number;
  coachJudged: number;
  coachMatches: number;
  coachBlunders: number;
  coachCombo: number;
  lastFeedback: LastCoachFeedback | null;
}

type LiveCoachMode = 'off' | 'after' | 'always';
type AiPaceMode = 'instant' | 'fast' | 'normal' | 'slow' | 'natural';
type DiscardControlMode = 'auto' | 'double' | 'single';

interface LastCoachFeedback {
  turnLabel: string;
  actual: string;
  actualProb: number;
  best: string;
  bestProb: number;
  verdict: 'match' | 'inacc' | 'blunder';
  topCandidates: Array<{ action: string; prob: number; dealIn?: number; dangerPoints?: number }>;
  tenpai?: number[];
  valueProbs?: number[];
  calledTile?: string;
  calledFrom?: number;
}

export type PlayVisualMode = 'motion' | 'classic';

export interface WinScoreDisplay {
  tierLabel: string;
  isLimitHand: boolean;
  hanFuLabel: string;
  pureScoreText: string;
  totalBasePointsText: string;
  bonuses: Array<{ kind: 'honba' | 'kyotaku'; text: string }>;
}

const LIMIT_HAND_LABELS = new Set([
  '만관',
  '하네만',
  '배만',
  '삼배만',
  '헤아림 역만',
  '역만',
]);

/**
 * Formats a winning hand's score display so limit tiers (만관/하네만/배만/삼배만/역만)
 * take primary visual precedence and pure hand points NEVER mix in honba/kyotaku sticks.
 */
export function formatWinScoreDisplay(w: {
  isTsumo: boolean;
  eval: { han: number; fu: number; yakuman: number; label: string };
  baseHandPoints?: number;
  tsumoSplit?: { oyaPay?: number; koPay: number; isOyaAll?: boolean };
  honbaCount?: number;
  honbaPoints?: number;
  kyotakuCount?: number;
  kyotakuPoints?: number;
  pointsWon: number;
}): WinScoreDisplay {
  const lbl = String(w.eval.label || '').trim();
  const isLimitHand =
    w.eval.yakuman > 0 ||
    LIMIT_HAND_LABELS.has(lbl) ||
    lbl.includes('역만') ||
    lbl.includes('만관') ||
    lbl.includes('하네만') ||
    lbl.includes('배만');
  const tierLabel = isLimitHand ? lbl : '';
  const hanFuLabel =
    w.eval.yakuman > 0
      ? lbl || '역만'
      : w.eval.fu > 0
        ? `${w.eval.han}판 ${w.eval.fu}부`
        : `${w.eval.han}판`;

  const honbaPts = Math.max(0, w.honbaPoints ?? 0);
  const kyotakuPts = Math.max(0, w.kyotakuPoints ?? 0);
  const pureBase =
    typeof w.baseHandPoints === 'number' && w.baseHandPoints > 0
      ? w.baseHandPoints
      : Math.max(0, w.pointsWon - honbaPts - kyotakuPts);
  const totalBasePointsText = `${pureBase.toLocaleString()}점`;

  let pureScoreText = pureBase.toLocaleString();
  if (w.isTsumo && w.tsumoSplit) {
    if (w.tsumoSplit.isOyaAll) {
      pureScoreText = `${w.tsumoSplit.koPay.toLocaleString()} 올`;
    } else if (w.tsumoSplit.oyaPay) {
      pureScoreText = `${w.tsumoSplit.koPay.toLocaleString()} / ${w.tsumoSplit.oyaPay.toLocaleString()}`;
    }
  }

  const bonuses: Array<{ kind: 'honba' | 'kyotaku'; text: string }> = [];
  if (honbaPts > 0) {
    const cnt = w.honbaCount && w.honbaCount > 0 ? w.honbaCount : Math.round(honbaPts / 300) || 1;
    bonuses.push({ kind: 'honba', text: `+${cnt}본장 (${honbaPts.toLocaleString()})` });
  }
  if (kyotakuPts > 0) {
    bonuses.push({ kind: 'kyotaku', text: `+공탁 ${kyotakuPts.toLocaleString()}` });
  }

  return {
    tierLabel,
    isLimitHand,
    hanFuLabel,
    pureScoreText,
    totalBasePointsText,
    bonuses,
  };
}

/**
 * Picks a realistic random concealed-hand slot index for an opponent's tedashi discard
 * (never picking the rightmost drawn slot when hand has >= 2 tiles).
 */
export function pickRandomTedashiGapIndex(concealedLen: number, rng: () => number = Math.random): number {
  if (concealedLen <= 1) return 0;
  const maxSlot = concealedLen - 2; // exclude rightmost drawn tile
  const r = Math.max(0, Math.min(0.999999, rng()));
  return Math.floor(r * (maxSlot + 1));
}

export interface FlightBoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Generates GPU-friendly WAAPI keyframes along a 3D spatial quadratic Bezier arc
 * (curves naturally in screen space while lifting in scale/shadow and rotating smoothly).
 */
export function computeCurvedFlightKeyframes(
  from: FlightBoxRect,
  to: FlightBoxRect,
  opts: { seatDeg?: number; isRiichi?: boolean; tilt3d?: boolean; steps?: number } = {},
): Keyframe[] {
  const steps = Math.max(4, Math.min(16, opts.steps ?? 10));
  const seatDeg = opts.seatDeg ?? 0;
  const startRot = seatDeg;
  const endRot = opts.isRiichi ? seatDeg - 90 : seatDeg;
  const endTiltX = opts.tilt3d ? 34 : 0;

  const x0 = from.left + from.width / 2;
  const y0 = from.top + from.height / 2;
  const x2 = to.left + to.width / 2;
  const y2 = to.top + to.height / 2;

  const dx = x2 - x0;
  const dy = y2 - y0;
  const dist = Math.hypot(dx, dy) || 1;
  // Natural slight lateral curve + upward 3D arc lift
  const curveAmt = Math.min(38, Math.max(8, dist * 0.14));
  const liftY = Math.min(32, 10 + dist * 0.07);
  const nx = -dy / dist;
  const ny = dx / dist;
  const x1 = (x0 + x2) / 2 + nx * curveAmt * 0.6;
  const y1 = (y0 + y2) / 2 + ny * curveAmt * 0.6 - liftY;

  const baseW = Math.max(12, to.width);
  const baseH = Math.max(12, to.height);
  const fromShort = Math.min(from.width, from.height);
  const startScale = Math.max(0.85, Math.min(1.38, fromShort / baseW));

  const frames: Keyframe[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const bx = u * u * x0 + 2 * u * t * x1 + t * t * x2;
    const by = u * u * y0 + 2 * u * t * y1 + t * t * y2;
    const zArc = Math.sin(Math.PI * t); // 0 -> 1 (apex) -> 0 (landing)
    const ease = 1 - Math.pow(1 - t, 3);
    const scale = (startScale * (1 - ease) + 1 * ease) * (1 + 0.16 * zArc);
    const rot = startRot + (endRot - startRot) * ease;
    const tiltX = endTiltX * ease;
    const shadowY = Math.round(2 + 14 * zArc);
    const shadowBlur = Math.round(3 + 12 * zArc);
    const shadowAlpha = (0.2 + 0.2 * zArc).toFixed(2);
    const persp = opts.tilt3d ? 'perspective(960px) ' : '';
    const tiltPart = tiltX > 0.1 ? ` rotateX(${tiltX.toFixed(1)}deg)` : '';
    frames.push({
      offset: t,
      transform: `translate3d(${(bx - baseW / 2).toFixed(1)}px, ${(by - baseH / 2).toFixed(1)}px, 0) ${persp}${tiltPart} rotate(${rot.toFixed(1)}deg) scale(${scale.toFixed(3)})`,
      filter: `drop-shadow(0 ${shadowY}px ${shadowBlur}px rgba(48, 34, 18, ${shadowAlpha}))`,
    });
  }
  return frames;
}

type HumanSeatChoice = 'random' | 'east' | 'south' | 'west' | 'north';

const PLAY_LOBBY_PREFS_KEY = 'pr_play_lobby_prefs_v1';
const PLAY_AUTOSORT_KEY = 'pr_play_autosort_v1';
const PLAY_CUSTOM_MAT_IMG_KEY = 'pr_play_custom_mat_img_v1';
const PLAY_USE_CUSTOM_IMG_KEY = 'pr_play_use_custom_mat_img_v1';
const PLAY_CUSTOM_MAT_IMG_AVG_KEY = 'pr_play_custom_mat_img_avg_v1';

function resizeCustomMatImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('이미지 읽기 실패'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('이미지 디코딩 실패'));
      img.onload = () => {
        const maxSide = 800;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(64, Math.round((img.naturalWidth || maxSide) * scale));
        const h = Math.max(64, Math.round((img.naturalHeight || maxSide) * scale));
        const cv = document.createElement('canvas');
        cv.width = w;
        cv.height = h;
        const g = cv.getContext('2d');
        if (g) g.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

const PLAY_FIRST_GUIDE_KEY = 'pr_play_first_guide_seen_v1';

interface SavedLobbyPrefs {
  mode: GameMode;
  matchLength: MatchLength;
  allowWestExtension: boolean;
  assignMode: 'random' | 'custom';
  randomBotKeys: [string, string, string];
  customSeatKeys: Record<'shimocha' | 'toimen' | 'kamicha', string>;
  humanSeatChoice: HumanSeatChoice;
  hideOpponentNames: boolean;
  excludeMiaiInRandom: boolean;
  coachModelKey: string;
  liveCoachMode: LiveCoachMode;
  blunderThresholdPct: 1 | 3 | 5 | 10;
  aiPace: AiPaceMode;
  discardControl: DiscardControlMode;
  visualMode: PlayVisualMode;
  tilt3d: boolean;
  tableMatTheme: TableMatThemeId;
  customMatColor: string;
  customSurroundColor: string;
  tileBackTheme: TileBackThemeId;
  customTileBackColor: string;
  assistHighlight: boolean;
  showDangerBar: boolean;
  showTsumogiri: boolean;
  doubleTapQuickAction: boolean;
  rightClickQuickAction: boolean;
}

const DEFAULT_LOBBY_PREFS: SavedLobbyPrefs = {
  mode: '4p',
  matchLength: 'south',
  allowWestExtension: true,
  assignMode: 'random',
  randomBotKeys: ['random', 'random', 'random'],
  customSeatKeys: { shimocha: 'random', toimen: 'random', kamicha: 'random' },
  humanSeatChoice: 'random',
  hideOpponentNames: false,
  excludeMiaiInRandom: false,
  coachModelKey: 'auto',
  liveCoachMode: 'after',
  blunderThresholdPct: 1,
  aiPace: 'normal',
  discardControl: 'auto',
  visualMode: 'motion',
  tilt3d: false,
  tableMatTheme: 'beige',
  customMatColor: '',
  customSurroundColor: '',
  tileBackTheme: 'amber',
  customTileBackColor: '',
  assistHighlight: true,
  showDangerBar: false,
  showTsumogiri: true,
  doubleTapQuickAction: false,
  rightClickQuickAction: true,
};

/**
 * Reconciles a user's manual hand ordering against the authoritative `hand`
 * while preserving the user's arrangement across draws, discards, and calls.
 * When `drawn` is present (own turn after draw), one copy of `drawn` is placed
 * at the rightmost slot (`drawnIdx = result.length - 1`).
 */
export function reconcileManualHandOrder(
  prevConcealedOrder: ReadonlyArray<string>,
  hand: ReadonlyArray<string>,
  drawn: string | null,
): { displayHand: string[]; concealedOrder: string[]; drawnIdx: number } {
  const concealed = [...hand];
  let hasDrawn = false;
  if (drawn !== null) {
    const di = concealed.lastIndexOf(drawn);
    if (di >= 0) {
      concealed.splice(di, 1);
      hasDrawn = true;
    }
  }
  const remCounts = new Map<string, number>();
  for (const t of concealed) remCounts.set(t, (remCounts.get(t) ?? 0) + 1);

  const nextConcealed: string[] = [];
  for (const t of prevConcealedOrder) {
    const cnt = remCounts.get(t) ?? 0;
    if (cnt > 0) {
      nextConcealed.push(t);
      remCounts.set(t, cnt - 1);
    }
  }
  for (const t of concealed) {
    const cnt = remCounts.get(t) ?? 0;
    if (cnt > 0) {
      nextConcealed.push(t);
      remCounts.set(t, cnt - 1);
    }
  }

  const displayHand = hasDrawn && drawn !== null ? [...nextConcealed, drawn] : [...nextConcealed];
  const drawnIdx = hasDrawn && drawn !== null ? displayHand.length - 1 : -1;
  return { displayHand, concealedOrder: nextConcealed, drawnIdx };
}

export class LivePlayController {
  private readonly cb: LivePlayControllerCallbacks;
  private container: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;
  private lastLayoutCache: {
    sig: string;
    isMobilePort: boolean;
    isWidePort: boolean;
    isShortLand: boolean;
    rvScale: string;
    hdW: string;
    mlW: string;
    shiftX: string;
    bottomPx: string;
    handHPx: string;
    dockBottomPx: string;
    compact: boolean;
  } | null = null;
  private checkpointTimer: number | null = null;

  private hasSavedLobbyPrefs = false;
  // Lobby settings (auto-persisted in localStorage)
  private mode: GameMode = DEFAULT_LOBBY_PREFS.mode;
  private matchLength: MatchLength = DEFAULT_LOBBY_PREFS.matchLength;
  private allowWestExtension = DEFAULT_LOBBY_PREFS.allowWestExtension;
  private assignMode: 'random' | 'custom' = DEFAULT_LOBBY_PREFS.assignMode;
  private randomBotKeys: [string, string, string] = [...DEFAULT_LOBBY_PREFS.randomBotKeys];
  private customSeatKeys: Record<'shimocha' | 'toimen' | 'kamicha', string> = {
    ...DEFAULT_LOBBY_PREFS.customSeatKeys,
  };
  private humanSeatChoice: HumanSeatChoice = DEFAULT_LOBBY_PREFS.humanSeatChoice;
  private hideOpponentNames = DEFAULT_LOBBY_PREFS.hideOpponentNames;
  private excludeMiaiInRandom = isMobileDevice();

  // Trainer & Assist settings (inspired by miai-trainer, unified across Prism/Miai/PxR)
  private coachModelKey = DEFAULT_LOBBY_PREFS.coachModelKey;
  private liveCoachMode: LiveCoachMode = DEFAULT_LOBBY_PREFS.liveCoachMode;
  private blunderThresholdPct: 1 | 3 | 5 | 10 = DEFAULT_LOBBY_PREFS.blunderThresholdPct;
  private aiPace: AiPaceMode = DEFAULT_LOBBY_PREFS.aiPace;
  private discardControl: DiscardControlMode = DEFAULT_LOBBY_PREFS.discardControl;
  private visualMode: PlayVisualMode = DEFAULT_LOBBY_PREFS.visualMode; // 'motion' (default) | 'classic'
  private tilt3d = DEFAULT_LOBBY_PREFS.tilt3d; // lightweight 2D-canvas 3D table mode (default OFF)
  private tableMatTheme: TableMatThemeId = DEFAULT_LOBBY_PREFS.tableMatTheme;
  private customMatColor = DEFAULT_LOBBY_PREFS.customMatColor;
  private customSurroundColor = DEFAULT_LOBBY_PREFS.customSurroundColor;
  private customMatImage = '';
  private useCustomMatImage = false;
  private customMatImageAvgColor = '';
  private customMatLibrary: LocalCustomMatItem[] = [];
  private activeCustomMatId = '';
  private themeObserver: MutationObserver | null = null;
  private tileBackTheme: TileBackThemeId = DEFAULT_LOBBY_PREFS.tileBackTheme;
  private customTileBackColor = DEFAULT_LOBBY_PREFS.customTileBackColor;
  private assistHighlight = DEFAULT_LOBBY_PREFS.assistHighlight; // 도라 강조 · 바닥 동일패 · 대기패 남은 매수
  private showDangerBar = DEFAULT_LOBBY_PREFS.showDangerBar; // 손패 하단 방총 위험도 표시 (복기 뷰어 통일)
  private showTsumogiri = DEFAULT_LOBBY_PREFS.showTsumogiri; // 버림패 쯔모기리·테다시 음영 구분
  private doubleTapQuickAction = DEFAULT_LOBBY_PREFS.doubleTapQuickAction;
  private rightClickQuickAction = DEFAULT_LOBBY_PREFS.rightClickQuickAction;
  private lastBoardTapAt = 0;
  private lastBoardTapX = 0;
  private lastBoardTapY = 0;

  // Transient animation & choreography state (never persisted)
  private activeShouts: Array<{
    seat: number;
    text: string;
    kind: 'chi' | 'pon' | 'kan' | 'riichi' | 'kita' | 'win';
    id: number;
    startedAt: number;
    durationMs: number;
  }> = [];
  private shoutSeq = 0;
  private shoutTimers = new Map<number, number>();
  private tedashiGap: {
    seat: number;
    gapIdx: number;
    selfDisplayTiles?: Array<string | null>;
    selfDrawnIdx?: number;
    oppCountBefore?: number;
  } | null = null;
  private roundRevealStage: 'none' | 'hora_reveal' | 'ryukyoku_reveal' | 'dialog' = 'none';
  private skipRevealResolve: (() => void) | null = null;
  private pendingFlight: {
    seat: number;
    tile: string;
    isRiichi: boolean;
    seatDeg: number;
    fromRect: FlightBoxRect;
    durationMs: number;
    targetSelector?: string;
  } | null = null;
  private active2dFlight: { seat: number; token: number; expiresAt: number } | null = null;
  private active2dFlightSeq = 0;
  private pendingFlipScope: {
    kind: 'self' | 'opp';
    seat: number;
    beforeRects: Map<string, DOMRect>;
    durationMs: number;
  } | null = null;
  private table3dRenderer: Table3DCanvasRenderer | null = null;
  private table3dCanvasEl: HTMLCanvasElement | null = null;
  private table3dCanvasBound = new WeakSet<HTMLCanvasElement>();
  private tileSvgsPreloaded = false;
  private table3dFlight: Table3DFlightAnim | null = null;
  private table3dHoraFx: Table3DHoraFx | null = null;
  private table3dRevealStartedAt = 0;
  private table3dImpactShakeAt = 0;
  private table3dSlides = new Map<number, Table3DTedashiSlide>();
  private table3dMeldSlams = new Map<number, Table3DMeldSlam>();
  private table3dRiichiStick: Table3DRiichiStickAnim | null = null;
  private riichiTossSeat = -1;
  private riichiTossAt = 0;
  private autoKita = false;
  private dock3dExpanded = false;

  // Active match state
  private game: RiichiLiveGame | null = null;
  private aiPool = new LiveAiPool();
  private lastPoolInitOpts: {
    mode: GameMode;
    eastOnly: boolean;
    seatOptions: Map<number, LiveAiOption>;
    coachSeat?: number;
    coachOption?: LiveAiOption | null;
  } | null = null;
  private coachOptActive: LiveAiOption | null = null;
  private humanSeat = 0;
  private loadingStatus = '';
  private loadingProgress = 0;
  private thinkingSeat: number | null = null;
  private riichiSelectMode = false;
  private callPickerKind: CallPickerKind = null;
  private autoSort = true; // 자동 정리 (리패): 기본 ON, 끄면 수동 리패 상태 유지
  private manualHandOrder: string[] = [];
  private manualOrderRoundKey = '';
  private autoWin = false;
  private noCall = false;
  private autoDiscard = false;
  private mobCtrlOpen = false;
  private isFullscreen = false;
  private isImmersive = false;
  private uiMinimal = true;
  private showScoreDiff = false;
  private centerDiffHovered = false;
  private centerDiffPinTimer: number | null = null;
  private lastSnap3D: Table3DSnapshot | null = null;
  private peekBoardOnSettle = false;
  private coachLoading = false;
  private hoveredTile: string | null = null;
  private selectedHandIdx: number | null = null; // for 2-tap discard mode
  private currentCoachEval: HumanCoachEval | null = null;
  private currentCoachEvalKey = '';
  private pendingCoachEval: { key: string; promise: Promise<HumanCoachEval | null> } | null = null;
  private lastCoachFeedback: LastCoachFeedback | null = null;
  private coachFlash: {
    seq: number;
    verdict: 'match' | 'inacc' | 'blunder';
    actual: string;
    actualProb: number;
    best: string;
    bestProb: number;
    combo: number;
    actualAnchor?: { x: number; y: number; w: number; h: number } | null;
    bestAnchor?: { x: number; y: number; w: number; h: number } | null;
    calledTile?: string;
    calledFrom?: number;
    startedAt: number;
    durationMs: number;
    vignetteDurationMs: number;
  } | null = null;
  private coachFlashSeq = 0;
  private coachFlashTimer: number | null = null;
  private lastCallPromptKey = '';
  private coachJudged = 0;
  private coachMatches = 0;
  private coachBlunders = 0;
  private coachCombo = 0;
  private audioMixerOpen = false;
  private volPopoverOpen = false;
  private volPopoverDocClickHandler: ((e: PointerEvent) => void) | null = null;
  private diagWindowErrHandler: ((ev: ErrorEvent) => void) | null = null;
  private diagRejectionHandler: ((ev: PromiseRejectionEvent) => void) | null = null;

  private diagSnap(): LiveDiagStateSnap | undefined {
    const g = this.game;
    if (!g) return undefined;
    return {
      r: `${g.bakaze}${g.kyokuNum}.${g.honba}`,
      p: g.phase,
      a: g.currentActor,
      h: this.humanSeat,
      evN: g.roundEvents.length,
      w: g.remainingWall,
      t: this.matchToken,
    };
  }

  private attachDiagErrorHooks(): void {
    if (typeof window === 'undefined' || this.diagWindowErrHandler) return;
    this.diagWindowErrHandler = (ev: ErrorEvent) => {
      if (!this.game) return;
      logLiveDiag('error', 'error', 'window_err', ev.message || 'script error', this.diagSnap());
    };
    this.diagRejectionHandler = (ev: PromiseRejectionEvent) => {
      if (!this.game) return;
      const reason = ev.reason instanceof Error ? ev.reason.message : String(ev.reason ?? 'rejection');
      logLiveDiag('error', 'error', 'unhandled_rej', reason, this.diagSnap());
    };
    window.addEventListener('error', this.diagWindowErrHandler);
    window.addEventListener('unhandledrejection', this.diagRejectionHandler);
  }

  private detachDiagErrorHooks(): void {
    if (typeof window === 'undefined') return;
    if (this.diagWindowErrHandler) {
      window.removeEventListener('error', this.diagWindowErrHandler);
      this.diagWindowErrHandler = null;
    }
    if (this.diagRejectionHandler) {
      window.removeEventListener('unhandledrejection', this.diagRejectionHandler);
      this.diagRejectionHandler = null;
    }
  }

  private beginDiagSession(
    tag: string,
    mode: GameMode,
    matchLength: MatchLength,
    seatAiMap: Map<number, LiveAiOption>,
    coachOpt: LiveAiOption | null,
  ): void {
    const pnum = mode === '3p' ? 3 : 4;
    const seats = Array.from({ length: pnum }, (_, s) =>
      s === this.humanSeat ? `s${s}:human` : `s${s}:${seatAiMap.get(s)?.key || 'ai'}`,
    );
    const info = getAndroidAppInfo();
    const platform = isAndroidNativeApp()
      ? 'Android App'
      : isDesktopNativeApp()
        ? getDesktopPlatformLabel()
        : 'Web';
    startLiveDiagSession({
      mode,
      matchLength,
      humanSeat: this.humanSeat,
      tilt3d: this.tilt3d,
      aiPace: this.aiPace,
      liveCoachMode: this.liveCoachMode,
      seats,
      coach: coachOpt?.key,
      platform,
      appVersion: info?.versionName,
    });
    logLiveDiag('info', 'match', tag, undefined, this.diagSnap());
    this.attachDiagErrorHooks();
  }
  private matchPreviewCombo = 0;
  private matchToken = 0;
  private driveLoopActive = false;
  private driveLoopRestartNeeded = false;
  private humanActionBusy = false;
  private autoActingHuman = false;
  private activeStagePointers = new Set<number>();
  private deferredCoachRenderPending = false;
  private cleanupActiveHandGesture: (() => void) | null = null;
  private activeMatchId = '';
  private activeMatchCreatedAt = 0;
  private activeSeatOptionKeys: Record<number, string> = {};
  private activeCoachOptionKey: string | null = null;
  private savedMatches: LiveMatchSummary[] = [];
  private savedCheckpoint: LiveMatchCheckpoint | null = null;
  private pageHideHandler: (() => void) | null = null;
  private lastAudioRoundRef: MjaiEvent | null = null;
  private lastAudioEventIdx = 0;
  private lastDrawnAnimKey = '';
  private lastDrawnAnimStartedAt = 0;
  private hidePendingHumanDraw = false;
  private undoStack: LiveUndoEntry[] = [];
  private pausedForMemo = false;
  private memoSheetOpen = false;
  private firstRunGuideOpen = false;
  private activeMemoText = '';
  private activeMemoTags = new Set<string>();
  private lastSavedBookmarkId: string | null = null;
  private bookmarkToastTimer: number | null = null;
  private bookmarkToastVisible = false;
  private endReviewSelectedVersions = new Set<string>();
  private showMatchFinalDialog = false;
  private tenpaiHelpOpen = false;
  private returnToViewerAfterPlayOn = false;
  private playOnOrigin: 'viewer' | 'editor' | null = null;
  private lastPlayOnOpts: {
    mode: GameMode;
    events: MjaiEvent[];
    seatNames: string[];
    humanSeat: number;
    matchLength?: MatchLength;
    preferredEngine?: 'prism' | 'review' | 'miai' | 'pxr' | 'lobby';
    preferredMiaiBot?: 'A' | 'B' | 'C' | 'H';
    reviewModelVersion?: string;
    shuffleHiddenOpponents?: boolean;
    playOnOrigin?: 'viewer' | 'editor';
    reviewStartStep?: number;
  } | null = null;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeHandler: (() => void) | null = null;
  private fsChangeHandler: (() => void) | null = null;

  constructor(cb: LivePlayControllerCallbacks) {
    this.cb = cb;
    this.loadPersistedPrefs();
  }

  private loadPersistedPrefs(): void {
    try {
      const sortRaw = localStorage.getItem(PLAY_AUTOSORT_KEY);
      if (sortRaw === '0') this.autoSort = false;
      else if (sortRaw === '1') this.autoSort = true;
    } catch {
      // ignore
    }
    try {
      const raw = localStorage.getItem(PLAY_LOBBY_PREFS_KEY);
      if (!raw) return;
      this.hasSavedLobbyPrefs = true;
      const p = JSON.parse(raw) as Partial<SavedLobbyPrefs>;
      if (p.mode === '3p' || p.mode === '4p') this.mode = p.mode;
      if (p.matchLength === 'single' || p.matchLength === 'east' || p.matchLength === 'south') {
        this.matchLength = p.matchLength;
      }
      if (typeof p.allowWestExtension === 'boolean') this.allowWestExtension = p.allowWestExtension;
      if (p.assignMode === 'random' || p.assignMode === 'custom') this.assignMode = p.assignMode;
      if (Array.isArray(p.randomBotKeys) && p.randomBotKeys.length === 3) {
        this.randomBotKeys = [
          String(p.randomBotKeys[0] || 'random'),
          String(p.randomBotKeys[1] || 'random'),
          String(p.randomBotKeys[2] || 'random'),
        ];
      }
      if (p.customSeatKeys && typeof p.customSeatKeys === 'object') {
        this.customSeatKeys = {
          shimocha: String(p.customSeatKeys.shimocha || 'random'),
          toimen: String(p.customSeatKeys.toimen || 'random'),
          kamicha: String(p.customSeatKeys.kamicha || 'random'),
        };
      }
      if (
        p.humanSeatChoice === 'random' ||
        p.humanSeatChoice === 'east' ||
        p.humanSeatChoice === 'south' ||
        p.humanSeatChoice === 'west' ||
        p.humanSeatChoice === 'north'
      ) {
        this.humanSeatChoice = p.humanSeatChoice;
      }
      if (this.mode === '3p' && this.humanSeatChoice === 'north') {
        this.humanSeatChoice = 'random';
      }
      if (typeof p.hideOpponentNames === 'boolean') this.hideOpponentNames = p.hideOpponentNames;
      if (typeof p.excludeMiaiInRandom === 'boolean') {
        this.excludeMiaiInRandom = p.excludeMiaiInRandom;
      } else {
        this.excludeMiaiInRandom = this.isMobileLiveDevice();
      }
      if (typeof p.coachModelKey === 'string' && p.coachModelKey) this.coachModelKey = p.coachModelKey;
      if (p.liveCoachMode === 'off' || p.liveCoachMode === 'after' || p.liveCoachMode === 'always') {
        this.liveCoachMode = p.liveCoachMode;
      }
      if (
        p.blunderThresholdPct === 1 ||
        p.blunderThresholdPct === 3 ||
        p.blunderThresholdPct === 5 ||
        p.blunderThresholdPct === 10
      ) {
        this.blunderThresholdPct = p.blunderThresholdPct;
      }
      if (
        p.aiPace === 'instant' ||
        p.aiPace === 'fast' ||
        p.aiPace === 'normal' ||
        p.aiPace === 'slow' ||
        p.aiPace === 'natural'
      ) {
        this.aiPace = p.aiPace;
      }
      if (p.discardControl === 'auto' || p.discardControl === 'double' || p.discardControl === 'single') {
        this.discardControl = p.discardControl;
      }
      if (p.visualMode === 'motion' || p.visualMode === 'classic') {
        this.visualMode = p.visualMode;
      }
      if (typeof p.tilt3d === 'boolean') this.tilt3d = p.tilt3d;
      if (typeof p.tableMatTheme === 'string' && p.tableMatTheme in TABLE_MAT_THEMES) {
        this.tableMatTheme = p.tableMatTheme as TableMatThemeId;
      }
      if (typeof p.customMatColor === 'string') {
        this.customMatColor = /^#[0-9a-f]{6}$/i.test(p.customMatColor) ? p.customMatColor : '';
      }
      if (typeof p.customSurroundColor === 'string') {
        this.customSurroundColor = /^#[0-9a-f]{6}$/i.test(p.customSurroundColor) ? p.customSurroundColor : '';
      }
      try {
        this.customMatImage = localStorage.getItem(PLAY_CUSTOM_MAT_IMG_KEY) || '';
        const useFlag = localStorage.getItem(PLAY_USE_CUSTOM_IMG_KEY);
        this.useCustomMatImage = Boolean(this.customMatImage && (useFlag === null || useFlag === '1'));
        const savedAvg = localStorage.getItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY) || '';
        this.customMatImageAvgColor = /^#[0-9a-f]{6}$/i.test(savedAvg) ? savedAvg : '';
        if (this.customMatImage && !this.customMatImageAvgColor) {
          void extractImageDominantColor(this.customMatImage).then((hex) => {
            if (!hex || !this.customMatImage) return;
            this.customMatImageAvgColor = hex;
            try {
              localStorage.setItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY, hex);
            } catch {
              // ignore
            }
            if (this.container && this.useCustomMatImage) this.render();
          });
        }
      } catch {
        this.customMatImage = '';
        this.useCustomMatImage = false;
        this.customMatImageAvgColor = '';
      }
      if (typeof p.tileBackTheme === 'string' && p.tileBackTheme in TILE_BACK_THEMES) {
        this.tileBackTheme = p.tileBackTheme as TileBackThemeId;
      }
      if (typeof p.customTileBackColor === 'string') {
        this.customTileBackColor = /^#[0-9a-f]{6}$/i.test(p.customTileBackColor) ? p.customTileBackColor : '';
      }
      if (typeof p.assistHighlight === 'boolean') this.assistHighlight = p.assistHighlight;
      if (typeof p.showDangerBar === 'boolean') this.showDangerBar = p.showDangerBar;
      if (typeof p.showTsumogiri === 'boolean') this.showTsumogiri = p.showTsumogiri;
      if (typeof p.doubleTapQuickAction === 'boolean') {
        this.doubleTapQuickAction = p.doubleTapQuickAction;
      } else {
        const legacy = p as Partial<{ doubleTapTsumogiri: boolean; doubleTapPass: boolean }>;
        if (typeof legacy.doubleTapTsumogiri === 'boolean' || typeof legacy.doubleTapPass === 'boolean') {
          this.doubleTapQuickAction = Boolean(legacy.doubleTapTsumogiri || legacy.doubleTapPass);
        }
      }
      if (typeof p.rightClickQuickAction === 'boolean') {
        this.rightClickQuickAction = p.rightClickQuickAction;
      }
    } catch {
      // ignore corrupted prefs
    }
  }

  private saveLobbyPrefs(): void {
    this.hasSavedLobbyPrefs = true;
    try {
      const payload: SavedLobbyPrefs = {
        mode: this.mode,
        matchLength: this.matchLength,
        allowWestExtension: this.allowWestExtension,
        assignMode: this.assignMode,
        randomBotKeys: [...this.randomBotKeys] as [string, string, string],
        customSeatKeys: { ...this.customSeatKeys },
        humanSeatChoice: this.humanSeatChoice,
        hideOpponentNames: this.hideOpponentNames,
        excludeMiaiInRandom: this.excludeMiaiInRandom,
        coachModelKey: this.coachModelKey,
        liveCoachMode: this.liveCoachMode,
        blunderThresholdPct: this.blunderThresholdPct,
        aiPace: this.aiPace,
        discardControl: this.discardControl,
        visualMode: this.visualMode,
        tilt3d: this.tilt3d,
        tableMatTheme: this.tableMatTheme,
        customMatColor: this.customMatColor,
        customSurroundColor: this.customSurroundColor,
        tileBackTheme: this.tileBackTheme,
        customTileBackColor: this.customTileBackColor,
        assistHighlight: this.assistHighlight,
        showDangerBar: this.showDangerBar,
        showTsumogiri: this.showTsumogiri,
        doubleTapQuickAction: this.doubleTapQuickAction,
        rightClickQuickAction: this.rightClickQuickAction,
      };
      localStorage.setItem(PLAY_LOBBY_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
  }

  private isDefaultColorPrefs(): boolean {
    return (
      !this.useCustomMatImage &&
      !this.customMatColor &&
      !this.customSurroundColor &&
      !this.customTileBackColor &&
      this.tableMatTheme === DEFAULT_LOBBY_PREFS.tableMatTheme &&
      this.tileBackTheme === DEFAULT_LOBBY_PREFS.tileBackTheme
    );
  }

  private resetColorPrefs(): void {
    this.tableMatTheme = DEFAULT_LOBBY_PREFS.tableMatTheme;
    this.customMatColor = '';
    this.customSurroundColor = '';
    this.tileBackTheme = DEFAULT_LOBBY_PREFS.tileBackTheme;
    this.customTileBackColor = '';
    this.setUseCustomMatImage(false);
    this.saveLobbyPrefs();
    this.render();
    this.cb.showToast('색상 선택을 기본값으로 초기화했습니다.');
  }

  private resetLobbyPrefs(): void {
    this.mode = DEFAULT_LOBBY_PREFS.mode;
    this.matchLength = DEFAULT_LOBBY_PREFS.matchLength;
    this.allowWestExtension = DEFAULT_LOBBY_PREFS.allowWestExtension;
    this.assignMode = DEFAULT_LOBBY_PREFS.assignMode;
    this.randomBotKeys = [...DEFAULT_LOBBY_PREFS.randomBotKeys];
    this.customSeatKeys = { ...DEFAULT_LOBBY_PREFS.customSeatKeys };
    this.humanSeatChoice = DEFAULT_LOBBY_PREFS.humanSeatChoice;
    this.hideOpponentNames = DEFAULT_LOBBY_PREFS.hideOpponentNames;
    this.excludeMiaiInRandom = this.isMobileLiveDevice();
    this.coachModelKey = DEFAULT_LOBBY_PREFS.coachModelKey;
    this.liveCoachMode = DEFAULT_LOBBY_PREFS.liveCoachMode;
    this.blunderThresholdPct = DEFAULT_LOBBY_PREFS.blunderThresholdPct;
    this.aiPace = DEFAULT_LOBBY_PREFS.aiPace;
    this.discardControl = DEFAULT_LOBBY_PREFS.discardControl;
    this.visualMode = DEFAULT_LOBBY_PREFS.visualMode;
    this.tilt3d = DEFAULT_LOBBY_PREFS.tilt3d;
    this.tableMatTheme = DEFAULT_LOBBY_PREFS.tableMatTheme;
    this.customMatColor = '';
    this.customSurroundColor = '';
    this.customMatImage = '';
    this.useCustomMatImage = false;
    this.customMatImageAvgColor = '';
    this.tileBackTheme = DEFAULT_LOBBY_PREFS.tileBackTheme;
    this.customTileBackColor = '';
    try {
      localStorage.removeItem(PLAY_CUSTOM_MAT_IMG_KEY);
      localStorage.removeItem(PLAY_USE_CUSTOM_IMG_KEY);
      localStorage.removeItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY);
    } catch {
      // ignore
    }
    this.assistHighlight = DEFAULT_LOBBY_PREFS.assistHighlight;
    this.showDangerBar = DEFAULT_LOBBY_PREFS.showDangerBar;
    this.showTsumogiri = DEFAULT_LOBBY_PREFS.showTsumogiri;
    this.doubleTapQuickAction = DEFAULT_LOBBY_PREFS.doubleTapQuickAction;
    this.rightClickQuickAction = DEFAULT_LOBBY_PREFS.rightClickQuickAction;
    playAudio.resetChannelPrefs();
    try {
      localStorage.removeItem(PLAY_LOBBY_PREFS_KEY);
    } catch {
      // ignore
    }
    this.hasSavedLobbyPrefs = false;
    this.syncPoolDefaults();
    this.render();
    this.cb.showToast('AI 대국 설정을 기본값으로 초기화했습니다.');
  }

  private syncScoreDiffDisplay(): void {
    const eff = this.showScoreDiff || this.centerDiffHovered;
    if (this.tilt3d && this.table3dRenderer && this.lastSnap3D) {
      this.lastSnap3D = { ...this.lastSnap3D, showScoreDiff: eff };
      this.table3dRenderer.setSnapshot(this.lastSnap3D);
    }
    const cbox = document.getElementById('pr-play-center-box');
    if (cbox) {
      cbox.classList.toggle('is-diff-pinned', eff);
    }
  }

  private toggleCenterScoreDiffPin(): void {
    if (this.centerDiffPinTimer !== null) {
      window.clearTimeout(this.centerDiffPinTimer);
      this.centerDiffPinTimer = null;
    }
    if (this.showScoreDiff) {
      // Clicking again while score diff is pinned immediately returns to normal scores!
      this.showScoreDiff = false;
      this.centerDiffHovered = false;
      this.syncScoreDiffDisplay();
      return;
    }
    this.showScoreDiff = true;
    this.syncScoreDiffDisplay();
    this.centerDiffPinTimer = window.setTimeout(() => {
      this.centerDiffPinTimer = null;
      this.showScoreDiff = false;
      this.syncScoreDiffDisplay();
    }, 1500);
  }

  private getActiveCustomMatImage(): string {
    return this.useCustomMatImage && this.customMatImage ? this.customMatImage : '';
  }

  private async refreshCustomMatLibrary(): Promise<void> {
    try {
      const items = await listCustomMatImages();
      this.customMatLibrary = items;
      const savedId = getSelectedCustomMatId();
      if (savedId) {
        const found = items.find((x) => x.id === savedId);
        if (found) {
          this.activeCustomMatId = found.id;
          this.customMatImage = found.dataUrl;
          this.useCustomMatImage = true;
          this.customMatImageAvgColor = found.avgColor || '';
          if (!found.avgColor) {
            const avg = await extractImageDominantColor(found.dataUrl);
            if (avg) {
              found.avgColor = avg;
              this.customMatImageAvgColor = avg;
              await updateCustomMatImage(found.id, { avgColor: avg });
            }
          }
        } else {
          this.activeCustomMatId = '';
          setSelectedCustomMatId('');
        }
      } else if (this.useCustomMatImage && !this.customMatImage && items.length > 0) {
        this.useCustomMatImage = false;
      }
      if (this.container) this.render();
    } catch {
      // ignore local storage errors
    }
  }

  private applyCustomMatLibraryItem(item: LocalCustomMatItem | null): void {
    if (!item) {
      this.activeCustomMatId = '';
      this.useCustomMatImage = false;
      setSelectedCustomMatId('');
      try {
        localStorage.setItem(PLAY_USE_CUSTOM_IMG_KEY, '0');
      } catch {
        // ignore
      }
      return;
    }
    this.activeCustomMatId = item.id;
    this.customMatImage = item.dataUrl;
    this.customMatImageAvgColor = item.avgColor || '';
    this.useCustomMatImage = true;
    setSelectedCustomMatId(item.id);
    try {
      localStorage.setItem(PLAY_USE_CUSTOM_IMG_KEY, '1');
    } catch {
      // ignore
    }
    if (!item.avgColor) {
      void extractImageDominantColor(item.dataUrl).then(async (avg) => {
        if (!avg) return;
        item.avgColor = avg;
        await updateCustomMatImage(item.id, { avgColor: avg });
        if (this.activeCustomMatId === item.id) {
          this.customMatImageAvgColor = avg;
          if (this.container) this.render();
        }
      });
    }
  }

  private setUseCustomMatImage(use: boolean): void {
    this.useCustomMatImage = Boolean(use && this.customMatImage);
    if (!this.useCustomMatImage) {
      this.activeCustomMatId = '';
      setSelectedCustomMatId('');
    }
    try {
      localStorage.setItem(PLAY_USE_CUSTOM_IMG_KEY, this.useCustomMatImage ? '1' : '0');
    } catch {
      // ignore
    }
  }

  private saveCustomMatImage(dataUrl: string, avgHex?: string): void {
    this.customMatImage = dataUrl;
    this.useCustomMatImage = Boolean(dataUrl);
    if (!dataUrl) {
      this.customMatImageAvgColor = '';
    } else if (avgHex && /^#[0-9a-f]{6}$/i.test(avgHex)) {
      this.customMatImageAvgColor = avgHex;
    }
    try {
      if (dataUrl) {
        localStorage.setItem(PLAY_CUSTOM_MAT_IMG_KEY, dataUrl);
        localStorage.setItem(PLAY_USE_CUSTOM_IMG_KEY, '1');
        if (this.customMatImageAvgColor) {
          localStorage.setItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY, this.customMatImageAvgColor);
        }
      } else {
        localStorage.removeItem(PLAY_CUSTOM_MAT_IMG_KEY);
        localStorage.removeItem(PLAY_USE_CUSTOM_IMG_KEY);
        localStorage.removeItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY);
      }
    } catch {
      // quota exceeded: keep in memory for current session
    }
    if (dataUrl && !avgHex) {
      void extractImageDominantColor(dataUrl).then((hex) => {
        if (!hex || this.customMatImage !== dataUrl) return;
        this.customMatImageAvgColor = hex;
        try {
          localStorage.setItem(PLAY_CUSTOM_MAT_IMG_AVG_KEY, hex);
        } catch {
          // ignore
        }
        if (this.container && this.useCustomMatImage) this.render();
      });
    }
  }

  private animateSelfHandFlipGlide(
    before: Map<string, DOMRect>,
    opts: { durationMs?: number; staggerMs?: number; liftArc?: boolean; movedKey?: string | null } = {},
  ): void {
    if (!this.container || before.size === 0) return;
    const dur = opts.durationMs ?? 280;
    const stagger = opts.staggerMs ?? 0;
    const liftArc = Boolean(opts.liftArc);
    const movedKey = opts.movedKey ?? null;
    let movedIdx = 0;

    this.container.querySelectorAll<HTMLElement>('[data-play-hand-key]').forEach((el) => {
      const k = el.getAttribute('data-play-hand-key');
      const prev = k ? before.get(k) : undefined;
      if (!prev) return;
      const after = el.getBoundingClientRect();
      const dx = prev.left - after.left;
      const dy = prev.top - after.top;
      if (Math.hypot(dx, dy) < 0.8) return;

      const isMoved = Boolean(movedKey && k === movedKey);
      const delay = stagger > 0 ? Math.min(96, movedIdx * stagger) : 0;
      movedIdx++;

      if (isMoved) {
        // Silky fingertip drop settlement from exact mid-air drag coordinates down into slot
        el.style.zIndex = '18';
        const anim = el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.06)` },
            { transform: 'translate3d(0, 0, 0) scale(1)' },
          ],
          { duration: dur, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
        anim.onfinish = () => {
          el.style.zIndex = '';
        };
        anim.oncancel = () => {
          el.style.zIndex = '';
        };
      } else if (liftArc && Math.abs(dx) > 22) {
        // Auto-sort "스스슥~" glide with delicate vertical arc so crossing tiles layer organically
        const arcY = dx < 0 ? -7 : 3;
        el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
            { transform: `translate3d(${(dx * 0.42).toFixed(1)}px, ${(dy * 0.42 + arcY).toFixed(1)}px, 0)`, offset: 0.48 },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: dur, delay, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
      } else {
        el.animate(
          [
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: dur, delay, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' },
        );
      }
    });
  }

  private setAutoSort(next: boolean): void {
    this.autoSort = next;
    if (next) {
      this.manualHandOrder = [];
      this.manualOrderRoundKey = '';
    }
    try {
      localStorage.setItem(PLAY_AUTOSORT_KEY, next ? '1' : '0');
    } catch {
      // ignore
    }
  }

  private async refreshSavedMatches(): Promise<void> {
    try {
      const [list, cp] = await Promise.all([
        listLiveMatchSummaries(),
        loadLiveMatchCheckpoint(),
      ]);
      this.savedMatches = list;
      this.savedCheckpoint = cp && cp.snapshot?.phase !== 'match_end' ? cp : null;
      if (!this.game && this.container) this.render();
    } catch {
      // ignore IndexedDB unavailable
    }
  }

  private schedulePersistCheckpoint(): void {
    if (typeof window === 'undefined') {
      this.persistActiveCheckpoint();
      return;
    }
    if (this.checkpointTimer !== null) {
      window.clearTimeout(this.checkpointTimer);
    }
    this.checkpointTimer = window.setTimeout(() => {
      this.checkpointTimer = null;
      this.persistActiveCheckpoint();
    }, 450);
  }

  private persistActiveCheckpoint(): void {
    if (this.checkpointTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.checkpointTimer);
      this.checkpointTimer = null;
    }
    const g = this.game;
    if (!g) return;
    if (g.phase === 'match_end') {
      this.savedCheckpoint = null;
      void clearLiveMatchCheckpoint().catch(() => {});
      return;
    }
    if (!this.activeMatchId) {
      this.activeMatchId = `live_${g.mode}_${Date.now()}`;
      this.activeMatchCreatedAt = Date.now();
    }
    const snap = g.toSnapshot();
    const now = Date.now();
    // Set savedCheckpoint synchronously so quitting to the lobby shows "이어하기" immediately!
    this.savedCheckpoint = {
      key: 'active',
      match_id: this.activeMatchId,
      created_at: this.activeMatchCreatedAt || now,
      updated_at: now,
      human_seat: this.humanSeat,
      seat_option_keys: { ...this.activeSeatOptionKeys },
      coach_option_key: this.activeCoachOptionKey,
      live_coach_mode: this.liveCoachMode,
      coach_judged: this.coachJudged,
      coach_matches: this.coachMatches,
      coach_blunders: this.coachBlunders,
      snapshot: snap,
      completed_pme3: null,
      completed_count: g.completedRoundsEvents.length,
    };
    void saveLiveMatchCheckpoint({
      matchId: this.activeMatchId,
      createdAt: this.activeMatchCreatedAt || now,
      humanSeat: this.humanSeat,
      seatOptionKeys: { ...this.activeSeatOptionKeys },
      coachOptionKey: this.activeCoachOptionKey,
      liveCoachMode: this.liveCoachMode,
      coachJudged: this.coachJudged,
      coachMatches: this.coachMatches,
      coachBlunders: this.coachBlunders,
      snapshot: snap,
      completedRounds: g.completedRoundsEvents,
    })
      .then((cp) => {
        if (cp && !this.game) this.savedCheckpoint = cp;
      })
      .catch(() => {});
  }

  private async persistCurrentMatchHistory(finished = false): Promise<void> {
    const g = this.game;
    if (!g || g.completedRoundsEvents.length === 0) return;
    if (!this.activeMatchId) {
      this.activeMatchId = `live_${g.mode}_${Date.now()}`;
      this.activeMatchCreatedAt = Date.now();
    }
    try {
      await saveLiveMatchRecord({
        id: this.activeMatchId,
        createdAt: this.activeMatchCreatedAt || Date.now(),
        mode: g.mode,
        matchLength: this.matchLength,
        humanSeat: this.humanSeat,
        seatNames: g.seatConfigs.map((c) => c.name),
        scores: [...g.scores],
        rounds: g.completedRoundsEvents,
        finished: finished || g.phase === 'match_end',
      });
      this.savedMatches = await listLiveMatchSummaries();
    } catch {
      // ignore persistence errors
    }
  }

  mount(el: HTMLElement): void {
    this.container = el;
    this.syncPoolDefaults();
    this.attachKeyHandler();
    this.attachFullscreenListener();
    if (typeof window !== 'undefined' && !this.pageHideHandler) {
      this.pageHideHandler = () => {
        if (this.game && this.game.phase !== 'match_end') {
          this.persistActiveCheckpoint();
        }
      };
      window.addEventListener('pagehide', this.pageHideHandler);
    }
    if (!this.themeObserver && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (this.container && this.game) {
          this.render();
        }
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
    this.render();
    void this.refreshSavedMatches();
    void this.refreshCustomMatLibrary();
  }

  unmount(): void {
    if (this.game && this.game.phase !== 'match_end') {
      this.persistActiveCheckpoint();
    } else {
      // No active match running: release idle WebGPU/WASM workers & weight cache immediately
      this.aiPool.close();
    }
    if (this.pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.pageHideHandler);
      this.pageHideHandler = null;
    }
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (this.isFullscreen) {
      this.setFullscreen(false, true);
    }
    if (this.isImmersive) {
      this.setImmersive(false, true);
    }
    this.detachVolPopoverDocListener();
    this.volPopoverOpen = false;
    this.cleanupActiveHandGesture?.();
    this.cleanupActiveHandGesture = null;
    this.activeStagePointers.clear();
    this.deferredCoachRenderPending = false;
    this.detachKeyHandler();
    this.detachDiagErrorHooks();
    this.detachFullscreenListener();
    this.disconnectBoardScaler();
    this.destroyTable3DRenderer();
    this.container = null;
  }

  destroyMatch(): void {
    if (this.game) {
      logLiveDiag('info', 'match', 'destroy_match', undefined, this.diagSnap());
    }
    this.detachDiagErrorHooks();
    this.detachVolPopoverDocListener();
    this.volPopoverOpen = false;
    if (this.game) {
      if (this.game.completedRoundsEvents.length > 0) {
        void this.persistCurrentMatchHistory(this.game.phase === 'match_end');
      }
      if (this.game.phase !== 'match_end') {
        this.persistActiveCheckpoint();
      } else {
        this.savedCheckpoint = null;
        void clearLiveMatchCheckpoint().catch(() => {});
      }
    }
    if (this.isFullscreen) {
      this.setFullscreen(false, true);
    }
    if (this.isImmersive) {
      this.setImmersive(false, true);
    }
    this.matchToken++;
    this.driveLoopActive = false;
    this.driveLoopRestartNeeded = false;
    this.humanActionBusy = false;
    this.autoActingHuman = false;
    this.cleanupActiveHandGesture?.();
    this.cleanupActiveHandGesture = null;
    this.activeStagePointers.clear();
    this.deferredCoachRenderPending = false;
    this.aiPool.close();
    this.lastPoolInitOpts = null;
    this.game = null;
    this.coachOptActive = null;
    this.thinkingSeat = null;
    this.loadingStatus = '';
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.mobCtrlOpen = false;
    this.coachLoading = false;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.pendingCoachEval = null;
    this.lastCoachFeedback = null;
    this.clearCoachFlash();
    this.lastCallPromptKey = '';
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;
    this.coachCombo = 0;
    this.noCall = false;
    this.autoDiscard = false;
    this.manualHandOrder = [];
    this.manualOrderRoundKey = '';
    this.activeMatchId = '';
    this.activeMatchCreatedAt = 0;
    this.lastAudioRoundRef = null;
    this.lastAudioEventIdx = 0;
    this.lastDrawnAnimKey = '';
    this.lastDrawnAnimStartedAt = 0;
    this.hidePendingHumanDraw = false;
    this.clearChoreographyState();
    this.destroyTable3DRenderer();
    playAudio.preloadVoices();
  }

  private clearChoreographyState(): void {
    for (const tid of this.shoutTimers.values()) window.clearTimeout(tid);
    this.shoutTimers.clear();
    this.activeShouts = [];
    this.tedashiGap = null;
    this.roundRevealStage = 'none';
    this.showMatchFinalDialog = false;
    this.skipRevealResolve?.();
    this.skipRevealResolve = null;
    this.pendingFlight = null;
    this.active2dFlight = null;
    this.pendingFlipScope = null;
    this.table3dFlight = null;
    this.table3dHoraFx = null;
    this.table3dRevealStartedAt = 0;
    this.table3dImpactShakeAt = 0;
    this.table3dSlides.clear();
    this.lastSnap3D = null;
    this.centerDiffHovered = false;
    if (this.centerDiffPinTimer !== null) {
      window.clearTimeout(this.centerDiffPinTimer);
      this.centerDiffPinTimer = null;
    }
    this.table3dMeldSlams.clear();
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.pr-play-fly-tile').forEach((el) => el.remove());
    }
    this.clearCoachFlash();
    this.lastCallPromptKey = '';
  }

  private clearCoachFlash(): void {
    if (this.coachFlashTimer !== null) {
      window.clearTimeout(this.coachFlashTimer);
      this.coachFlashTimer = null;
    }
    this.coachFlash = null;
    if (typeof document !== 'undefined') {
      document.getElementById('pr-play-coach-portal')?.remove();
      document.getElementById('pr-play-coach-vignette')?.remove();
      document.getElementById('pr-play-coach-note')?.remove();
    }
  }

  /** Lightweight in-place status update when an AI starts thinking — avoids tearing down the whole DOM! */
  private syncThinkingUi(): void {
    if (!this.container) return;
    const statusEl = this.container.querySelector<HTMLElement>('.pr-play-turn-status');
    if (statusEl && this.thinkingSeat !== null) {
      statusEl.textContent = 'AI 생각 중';
    }
  }

  private destroyTable3DRenderer(): void {
    this.table3dRenderer?.destroy();
    this.table3dRenderer = null;
    this.table3dCanvasEl = null;
  }

  private attachFullscreenListener(): void {
    this.detachFullscreenListener();
    if (typeof document === 'undefined') return;
    this.fsChangeHandler = () => {
      if (isAndroidNativeApp()) return;
      if (!document.fullscreenElement && this.isFullscreen) {
        // Sync if browser exited native fullscreen via ESC key
        this.isFullscreen = false;
        document.body.classList.remove('pr-play-fullscreen');
        document.documentElement.classList.remove('pr-play-fullscreen');
        try {
          (screen.orientation as unknown as { unlock?: () => void })?.unlock?.();
        } catch {
          // ignore
        }
        if (this.game && this.container) this.render();
      }
    };
    document.addEventListener('fullscreenchange', this.fsChangeHandler);
  }

  private detachFullscreenListener(): void {
    if (this.fsChangeHandler && typeof document !== 'undefined') {
      document.removeEventListener('fullscreenchange', this.fsChangeHandler);
      this.fsChangeHandler = null;
    }
  }

  private setFullscreen(enabled: boolean, skipRender = false): void {
    this.isFullscreen = enabled;
    this.lastLayoutCache = null;
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('pr-play-fullscreen', enabled);
      document.documentElement.classList.toggle('pr-play-fullscreen', enabled);
    }
    if (isAndroidNativeApp()) {
      setNativePlayFullscreen(enabled);
    } else if (typeof document !== 'undefined') {
      try {
        if (enabled) {
          const req = document.documentElement.requestFullscreen?.();
          if (req && typeof req.then === 'function') {
            req
              .then(() => {
                try {
                  const lockFn = (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock;
                  if (typeof lockFn === 'function') {
                    void lockFn.call(screen.orientation, 'landscape').catch(() => {});
                  }
                } catch {
                  // ignore
                }
              })
              .catch(() => {});
          }
        } else {
          if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {});
          }
          try {
            (screen.orientation as unknown as { unlock?: () => void })?.unlock?.();
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }
    }
    if (!skipRender && this.game && this.container) {
      this.render();
      window.setTimeout(() => {
        this.attachBoardScaler();
        this.table3dRenderer?.scheduleDraw();
      }, 180);
      window.setTimeout(() => {
        this.attachBoardScaler();
        this.table3dRenderer?.scheduleDraw();
      }, 420);
    }
  }

  private setImmersive(enabled: boolean, skipRender = false): void {
    this.isImmersive = enabled;
    this.lastLayoutCache = null;
    if (enabled && this.volPopoverOpen) {
      this.volPopoverOpen = false;
      this.detachVolPopoverDocListener();
    }
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('pr-play-immersive', enabled);
      document.documentElement.classList.toggle('pr-play-immersive', enabled);
    }
    if (!skipRender && this.game && this.container) {
      this.render();
      window.setTimeout(() => {
        this.attachBoardScaler();
        this.table3dRenderer?.scheduleDraw();
      }, 120);
    }
  }

  exitImmersiveModeIfActive(): boolean {
    if (!this.isImmersive) return false;
    this.setImmersive(false);
    return true;
  }

  private isAutoDoubleTapDevice(): boolean {
    return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  }

  private isTouchCapableDevice(): boolean {
    return (
      typeof window !== 'undefined' &&
      Boolean(
        window.matchMedia?.('(any-pointer: coarse)').matches ||
          window.matchMedia?.('(pointer: coarse)').matches ||
          (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0),
      )
    );
  }

  private hasFinePointerDevice(): boolean {
    if (isAndroidNativeApp()) return false;
    return (
      typeof window !== 'undefined' &&
      Boolean(
        window.matchMedia?.('(any-pointer: fine)').matches ||
          window.matchMedia?.('(pointer: fine)').matches ||
          !this.isTouchCapableDevice(),
      )
    );
  }

  private usesDoubleTap(): boolean {
    if (this.discardControl === 'double') return true;
    if (this.discardControl === 'single') return false;
    return this.isAutoDoubleTapDevice();
  }

  private attachKeyHandler(): void {
    this.detachKeyHandler();
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.game || !this.container) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape' && this.volPopoverOpen) {
          e.preventDefault();
          this.closeVolPopover();
        } else if (e.key === 'Escape' && this.memoSheetOpen) {
          e.preventDefault();
          this.closeMemoSheet(true);
        }
        return;
      }
      if (e.key === 'Escape') {
        if (this.volPopoverOpen) {
          e.preventDefault();
          this.closeVolPopover();
          return;
        }
        if (this.firstRunGuideOpen) {
          e.preventDefault();
          this.closeFirstRunGuide(true);
          return;
        }
        if (this.memoSheetOpen) {
          e.preventDefault();
          this.closeMemoSheet(true);
          return;
        }
        if (this.riichiSelectMode || this.callPickerKind || this.selectedHandIdx !== null) {
          this.riichiSelectMode = false;
          this.callPickerKind = null;
          this.selectedHandIdx = null;
          this.render();
          return;
        }
        if (this.isImmersive) {
          e.preventDefault();
          this.setImmersive(false);
        }
        return;
      }
      if (this.memoSheetOpen || this.firstRunGuideOpen) return;

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.code === 'KeyI') {
          e.preventDefault();
          this.setImmersive(!this.isImmersive);
          return;
        }
        if (e.code === 'KeyA') {
          e.preventDefault();
          this.cycleLiveCoachMode();
          return;
        }
        if (e.code === 'KeyZ') {
          e.preventDefault();
          this.undoLastDecision();
          return;
        }
        if (e.code === 'KeyS') {
          e.preventDefault();
          this.saveLivePositionBookmark(false);
          return;
        }
      }

      const legal = this.game.getLegalActions(this.humanSeat);
      if (!legal.length) return;
      if (e.code === 'Space') {
        const pass = legal.find((a) => a.kind === 'pass');
        if (pass) {
          e.preventDefault();
          void this.handleHumanAction(pass);
        }
      }
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  hasActiveMatch(): boolean {
    return Boolean(this.game && this.game.phase !== 'match_end');
  }

  /**
   * Release Live Play AI workers / WebGPU devices / cached model weights before heavy
   * full-game review runs so GPU VRAM & memory never contend (and prevent WebGPU->WASM fallback).
   * Active `this.game` state is preserved and `resumeFromMidGameReview()` transparently re-warms the pool.
   */
  releaseAiPoolForReview(): void {
    this.aiPool.close();
  }

  resumeFromMidGameReview(): void {
    if (!this.game || this.game.phase === 'match_end') return;
    this.pausedForMemo = false;
    this.memoSheetOpen = false;
    this.humanActionBusy = false;
    this.autoActingHuman = false;
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.selectedHandIdx = null;
    this.hoveredTile = null;
    this.tedashiGap = null;
    this.activeStagePointers.clear();
    this.deferredCoachRenderPending = false;
    const token = ++this.matchToken;
    if (!this.aiPool.isActive() && this.lastPoolInitOpts) {
      const poolOpts = this.lastPoolInitOpts;
      this.loadingStatus = 'AI 대국 워커 복구 중…';
      this.loadingProgress = 10;
      this.render();
      void this.aiPool
        .initForMatch({
          ...poolOpts,
          onStatus: (msg, pct) => {
            if (token !== this.matchToken) return;
            this.loadingStatus = msg;
            if (typeof pct === 'number') this.loadingProgress = Math.max(10, Math.min(100, pct));
            this.render();
          },
        })
        .then(() => {
          if (token !== this.matchToken) return;
          this.loadingStatus = '';
          this.loadingProgress = 100;
          this.render();
          void this.driveGameLoop(token);
        })
        .catch((err) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = '';
          this.cb.showToast(`AI 대국 복구 실패: ${err instanceof Error ? err.message : String(err)}`);
          this.render();
        });
      return;
    }
    this.render();
    void this.driveGameLoop(token);
  }

  private cycleLiveCoachMode(): void {
    if (!this.game) return;
    if (!buildLiveAiOptions(this.cb.getModels(), this.game.mode).length) return;
    this.liveCoachMode =
      this.liveCoachMode === 'off'
        ? 'after'
        : this.liveCoachMode === 'after'
          ? 'always'
          : 'off';
    if (this.liveCoachMode !== 'after') {
      this.clearCoachFlash();
    }
    this.saveLobbyPrefs();
    this.persistActiveCheckpoint();
    const label =
      this.liveCoachMode === 'off'
        ? '실시간 AI: OFF'
        : this.liveCoachMode === 'after'
          ? '실시간 AI: 버린 직후'
          : '실시간 AI: 항상 표시';
    this.cb.showToast(label);
    this.render();
    if (this.liveCoachMode !== 'off') {
      void this.refreshHumanCoach(this.matchToken);
    }
  }

  private pushUndoSnapshot(): void {
    if (!this.game) return;
    this.undoStack.push({
      snapshot: this.game.toSnapshot(),
      completedCount: this.game.completedRoundsEvents.length,
      coachJudged: this.coachJudged,
      coachMatches: this.coachMatches,
      coachBlunders: this.coachBlunders,
      coachCombo: this.coachCombo,
      lastFeedback: this.lastCoachFeedback ? { ...this.lastCoachFeedback } : null,
    });
    if (this.undoStack.length > 40) {
      this.undoStack.shift();
    }
  }

  private undoLastDecision(): void {
    if (!this.game) return;
    if (this.undoStack.length === 0) {
      this.cb.showToast('되돌릴 직전 수순이 없습니다.');
      return;
    }
    const entry = this.undoStack.pop()!;
    const token = ++this.matchToken;
    const completed = this.game.completedRoundsEvents.slice(0, entry.completedCount);
    const restored = RiichiLiveGame.fromSnapshot(entry.snapshot, completed);
    this.game = restored;
    this.thinkingSeat = null;
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.tenpaiHelpOpen = false;
    this.autoDiscard = false;
    this.coachJudged = entry.coachJudged;
    this.coachMatches = entry.coachMatches;
    this.coachBlunders = entry.coachBlunders;
    this.coachCombo = entry.coachCombo;
    this.lastCoachFeedback = entry.lastFeedback;
    this.lastAudioRoundRef = restored.roundEvents[0] ?? null;
    this.lastAudioEventIdx = restored.roundEvents.length;
    this.lastDrawnAnimKey = '';
    this.persistActiveCheckpoint();
    this.cb.showToast('직전 판단 시점으로 되돌렸습니다.');
    logLiveDiag('info', 'human', 'undo', `stack=${this.undoStack.length}`, this.diagSnap());
    this.render();
    if (this.liveCoachMode !== 'off' || this.showDangerBar) {
      void this.refreshHumanCoach(token);
    }
  }

  private saveLivePositionBookmark(openMemoSheet: boolean): void {
    const g = this.game;
    if (!g) return;
    const h = this.humanSeat;
    const roundIdx = Math.min(63, g.completedRoundsEvents.length);
    const stepIdx = Math.min(1200, g.roundEvents.length);
    const turnNum = (g.rivers[h]?.length || 0) + 1;
    const roundLbl = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국${g.honba > 0 ? ` ${g.honba}본장` : ''}`;
    const paipuId = (this.activeMatchId || `live_${Date.now()}`).slice(0, 150);
    const bmId = `live_${paipuId}_${roundIdx}_${stepIdx}`;
    const rawHand = [...(g.hands[h] || [])];
    const drawn = g.afterCall ? '' : g.drawnTile[h] || '';
    const hand13 = drawn && rawHand.length > 13 ? (() => {
      const copy = [...rawHand];
      const idx = copy.lastIndexOf(drawn);
      if (idx >= 0) copy.splice(idx, 1);
      return copy.slice(0, 14);
    })() : rawHand.slice(0, 14);

    const existingList = (() => {
      try {
        return readStoredBookmarks();
      } catch {
        return [] as StoredBookmark[];
      }
    })();
    const existing = existingList.find((b) => b.id === bmId);
    const prevNote = typeof existing?.note === 'string' ? existing.note : '';
    const prevTags = Array.isArray(existing?.tags)
      ? existing.tags.filter((x): x is string => typeof x === 'string')
      : [];

    const bm: StoredBookmark = {
      id: bmId,
      paipu_id: paipuId,
      mode: g.mode,
      scope: 'moment',
      seat_id: h,
      round_idx: roundIdx,
      step_idx: stepIdx,
      title: `${roundLbl} ${turnNum}순 (AI 대국)`,
      note: prevNote,
      tags: prevTags,
      created_at: existing?.created_at ?? Date.now(),
      snapshot: {
        hand: hand13,
        drawn,
        actual: this.lastCoachFeedback?.actual || undefined,
        best: this.currentCoachEval?.candidates?.[0]?.action || this.lastCoachFeedback?.best || undefined,
        model_version: this.coachOptActive?.modelVersion || undefined,
      },
    };
    const nextList = existing
      ? existingList.map((b) => (b.id === bmId ? bm : b))
      : [bm, ...existingList];
    try {
      saveStoredBookmarks(nextList, 'local');
      this.lastSavedBookmarkId = bmId;
      this.activeMemoText = prevNote;
      this.activeMemoTags = new Set(prevTags);
    } catch (err) {
      this.cb.showToast(err instanceof Error ? err.message : '국면을 저장하지 못했습니다.');
      return;
    }

    if (openMemoSheet) {
      this.openMemoSheetForLastBookmark();
      return;
    }

    this.bookmarkToastVisible = true;
    if (this.bookmarkToastTimer !== null) window.clearTimeout(this.bookmarkToastTimer);
    this.bookmarkToastTimer = window.setTimeout(() => {
      this.bookmarkToastVisible = false;
      this.bookmarkToastTimer = null;
      this.render();
    }, 4500);
    this.render();
  }

  private openMemoSheetForLastBookmark(): void {
    if (!this.game || !this.lastSavedBookmarkId) return;
    this.pausedForMemo = true;
    this.memoSheetOpen = true;
    this.bookmarkToastVisible = false;
    if (this.bookmarkToastTimer !== null) {
      window.clearTimeout(this.bookmarkToastTimer);
      this.bookmarkToastTimer = null;
    }
    ++this.matchToken;
    this.thinkingSeat = null;
    this.render();
    window.setTimeout(() => {
      (document.getElementById('pr-play-memo-input') as HTMLTextAreaElement | null)?.focus();
    }, 30);
  }

  private hasSeenFirstRunGuide(): boolean {
    try {
      return localStorage.getItem(PLAY_FIRST_GUIDE_KEY) === '1';
    } catch {
      return true;
    }
  }

  private markFirstRunGuideSeen(): void {
    try {
      localStorage.setItem(PLAY_FIRST_GUIDE_KEY, '1');
    } catch {
      // ignore storage errors
    }
  }

  private closeFirstRunGuide(resumeGame: boolean): void {
    this.firstRunGuideOpen = false;
    this.pausedForMemo = false;
    this.markFirstRunGuideSeen();
    this.render();
    if (resumeGame && this.game && this.game.phase !== 'round_end' && this.game.phase !== 'match_end') {
      const token = ++this.matchToken;
      void this.driveGameLoop(token);
      if (this.liveCoachMode !== 'off') {
        void this.refreshHumanCoach(token);
      }
    }
  }

  private closeMemoSheet(resumeGame: boolean): void {
    this.memoSheetOpen = false;
    this.pausedForMemo = false;
    this.render();
    if (resumeGame && this.game && this.game.phase !== 'round_end' && this.game.phase !== 'match_end') {
      const token = ++this.matchToken;
      void this.driveGameLoop(token);
    }
  }

  private saveMemoAndResume(): void {
    if (this.lastSavedBookmarkId) {
      try {
        const list = readStoredBookmarks();
        const tagsArr = Array.from(this.activeMemoTags);
        const noteStr = this.activeMemoText.trim().slice(0, 500);
        const next = list.map((b) => {
          if (b.id !== this.lastSavedBookmarkId) return b;
          const baseTitle = String(b.title || '').replace(/\s*·\s*#.*$/, '');
          const tagSuffix = tagsArr.length ? ` · ${tagsArr.join(' ')}` : '';
          return {
            ...b,
            title: `${baseTitle}${tagSuffix}`.slice(0, 1024),
            note: noteStr,
            tags: tagsArr,
          };
        });
        saveStoredBookmarks(next, 'local');
        this.cb.showToast('국면 메모를 저장하고 대국을 재개합니다.');
      } catch {
        this.cb.showToast('메모 저장에 실패했습니다.');
      }
    }
    this.closeMemoSheet(true);
  }

  /**
   * Launch an instant live AI match starting from an exact review/editor position
   * ("이 국면부터 AI 대국 이어 치기").
   */
  async startFromReplayPosition(opts: {
    mode: GameMode;
    events: MjaiEvent[];
    seatNames: string[];
    humanSeat: number;
    matchLength?: MatchLength;
    preferredEngine?: 'prism' | 'review' | 'miai' | 'pxr' | 'lobby';
    preferredMiaiBot?: 'A' | 'B' | 'C' | 'H';
    reviewModelVersion?: string;
    shuffleHiddenOpponents?: boolean;
    playOnOrigin?: 'viewer' | 'editor';
    reviewStartStep?: number;
  }): Promise<void> {
    const aiOpts = buildLiveAiOptions(this.cb.getModels(), opts.mode);
    if (!aiOpts.length) {
      this.cb.showToast(`${opts.mode.toUpperCase()} 로컬 모델이 없어 AI 대국을 시작할 수 없습니다.`);
      return;
    }

    const token = ++this.matchToken;
    this.aiPool.close();
    this.mode = opts.mode;
    this.matchLength = opts.matchLength ?? 'single';
    this.humanSeat = opts.humanSeat;
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.pendingCoachEval = null;
    this.lastCoachFeedback = null;
    this.clearCoachFlash();
    this.lastCallPromptKey = '';
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;
    this.coachCombo = 0;
    this.undoStack = [];
    this.pausedForMemo = false;
    this.memoSheetOpen = false;
    this.firstRunGuideOpen = false;
    this.bookmarkToastVisible = false;
    this.endReviewSelectedVersions.clear();
    this.showMatchFinalDialog = false;
    this.tenpaiHelpOpen = false;
    this.returnToViewerAfterPlayOn = true;
    this.playOnOrigin = opts.playOnOrigin ?? 'viewer';
    this.lastPlayOnOpts = {
      mode: opts.mode,
      events: opts.events.map((e) => ({ ...e })),
      seatNames: [...opts.seatNames],
      humanSeat: opts.humanSeat,
      matchLength: opts.matchLength,
      preferredEngine: opts.preferredEngine,
      preferredMiaiBot: opts.preferredMiaiBot,
      reviewModelVersion: opts.reviewModelVersion,
      shuffleHiddenOpponents: opts.shuffleHiddenOpponents,
      playOnOrigin: this.playOnOrigin,
      reviewStartStep: opts.reviewStartStep,
    };
    this.noCall = false;
    this.autoDiscard = false;
    this.manualHandOrder = [];
    this.manualOrderRoundKey = '';
    this.activeMatchId = `playon_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    this.activeMatchCreatedAt = Date.now();
    this.lastDrawnAnimKey = '';
    playAudio.preloadVoices();

    const pnum = opts.mode === '3p' ? 3 : 4;
    const seatAiMap = new Map<number, LiveAiOption>();
    const usedKeys = new Set<string>();
    this.activeSeatOptionKeys = {};

    const prefEng = opts.preferredEngine ?? 'prism';
    const wantBot = opts.preferredMiaiBot ?? 'B';
    const wantRevMv = String(opts.reviewModelVersion || '').trim().toLowerCase();
    const prismOpt = aiOpts.find((o) => o.model.engine === 'prism');
    const pxrOpt = aiOpts.find((o) => o.model.engine === 'pxr');
    const miaiOpt =
      aiOpts.find((o) => o.model.engine === 'miai' && o.bot === wantBot) ??
      aiOpts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ??
      aiOpts.find((o) => o.model.engine === 'miai');
    const reviewMatchedOpt = wantRevMv
      ? aiOpts.find((o) => o.modelVersion.toLowerCase() === wantRevMv) ??
        (wantRevMv.includes('prism')
          ? prismOpt
          : wantRevMv.startsWith('pxr')
            ? pxrOpt
            : wantRevMv.startsWith('miai')
              ? aiOpts.find((o) => o.model.engine === 'miai' && wantRevMv.endsWith(`-${(o.bot || '').toLowerCase()}`)) ?? miaiOpt
              : undefined)
      : undefined;

    const singlePreferredOpt: LiveAiOption | undefined =
      prefEng === 'prism'
        ? (prismOpt ?? miaiOpt ?? pxrOpt)
        : prefEng === 'review'
          ? (reviewMatchedOpt ?? prismOpt ?? miaiOpt ?? pxrOpt)
          : prefEng === 'miai'
            ? (miaiOpt ?? prismOpt ?? pxrOpt)
            : prefEng === 'pxr'
              ? (pxrOpt ?? prismOpt ?? miaiOpt)
              : undefined;

    if (singlePreferredOpt) {
      for (let s = 0; s < pnum; s++) {
        if (s === this.humanSeat) continue;
        seatAiMap.set(s, singlePreferredOpt);
        this.activeSeatOptionKeys[s] = singlePreferredOpt.key;
      }
    } else {
      // 'lobby' mode: follow user's lobby seat/bot selection
      const lobbyKeys =
        this.assignMode === 'custom'
          ? (opts.mode === '3p'
              ? [this.customSeatKeys.shimocha, this.customSeatKeys.kamicha]
              : [this.customSeatKeys.shimocha, this.customSeatKeys.toimen, this.customSeatKeys.kamicha])
          : this.randomBotKeys;
      let slotIdx = 0;
      for (let off = 1; off < pnum; off++) {
        const s = (this.humanSeat + off) % pnum;
        const wantK = lobbyKeys[slotIdx++];
        const chosen =
          (wantK && wantK !== 'random' ? aiOpts.find((o) => o.key === wantK) : undefined) ??
          this.pickDistinctRandom(aiOpts, usedKeys);
        usedKeys.add(chosen.key);
        seatAiMap.set(s, chosen);
        this.activeSeatOptionKeys[s] = chosen.key;
      }
    }

    const needCoach = this.liveCoachMode !== 'off' || this.showDangerBar;
    const coachOpt = needCoach ? (singlePreferredOpt ?? this.resolveCoachOption(aiOpts)) : null;
    this.coachOptActive = coachOpt;
    this.activeCoachOptionKey = coachOpt ? coachOpt.key : null;

    const playerName = this.cb.getPlayerName() || opts.seatNames[this.humanSeat] || '나';
    const seatConfigs: LiveSeatConfig[] = Array.from({ length: pnum }, (_, s) => {
      if (s === this.humanSeat) {
        return { seat: s, name: playerName, isHuman: true };
      }
      const ai = seatAiMap.get(s)!;
      return {
        seat: s,
        name: ai.shortLabel,
        isHuman: false,
        modelLabel: ai.shortLabel,
        modelVersion: ai.modelVersion,
      };
    });

    this.loadingStatus = '선택한 국면에서 AI 대국 준비 중…';
    this.loadingProgress = 4;
    this.render();

    try {
      this.lastPoolInitOpts = {
        mode: opts.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: new Map(seatAiMap),
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
      };
      await this.aiPool.initForMatch({
        mode: opts.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: seatAiMap,
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
        onStatus: (msg, pct) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = msg;
          if (typeof pct === 'number') this.loadingProgress = Math.max(4, Math.min(100, pct));
          this.render();
        },
      });
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.loadingProgress = 100;
      const liveGame = RiichiLiveGame.fromReplayPrefix({
        mode: opts.mode,
        matchLength: this.matchLength,
        allowWestExtension: this.allowWestExtension,
        seatConfigs,
        events: opts.events,
        humanSeat: this.humanSeat,
        shuffleHiddenOpponents: opts.shuffleHiddenOpponents,
        reviewStartStep: opts.reviewStartStep,
      });
      this.game = liveGame;
      this.beginDiagSession('play_on_start', opts.mode, this.matchLength, seatAiMap, coachOpt);
      this.lastAudioRoundRef = liveGame.roundEvents[0] ?? null;
      this.lastAudioEventIdx = liveGame.roundEvents.length;
      this.persistActiveCheckpoint();
      this.cb.showToast('선택한 국면부터 AI 대국을 이어서 시작합니다.');
      if (!this.hasSeenFirstRunGuide()) {
        this.firstRunGuideOpen = true;
        this.pausedForMemo = true;
        this.render();
      } else {
        this.render();
        void this.driveGameLoop(token);
      }
    } catch (err) {
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = null;
      this.cb.showToast(`국면 이어 치기 실패: ${err instanceof Error ? err.message : String(err)}`);
      this.render();
    }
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

  private attachBoardScaler(): void {
    this.disconnectBoardScaler();
    const outer = document.getElementById('pr-play-board-outer');
    const board = outer?.querySelector<HTMLElement>('.rv-board');
    const selfBar = document.getElementById('pr-play-self-bar');
    const g = this.game;
    const h = this.humanSeat;
    const meldsCount = g ? (g.melds[h] || []).length : 0;
    const curHandLen = g ? (g.hands[h]?.length || 13) : 13;
    const stageElSigRef = outer?.parentElement || selfBar?.parentElement;
    const sigStageW = stageElSigRef?.clientWidth || 0;
    const sigStageH = stageElSigRef?.clientHeight || 0;
    const layoutSig = `${window.innerWidth}x${window.innerHeight}|${sigStageW}x${sigStageH}|${this.tilt3d ? 1 : 0}|${this.uiMinimal ? 1 : 0}|${this.isImmersive ? 1 : 0}|${this.isFullscreen ? 1 : 0}|${meldsCount}|${curHandLen}`;
    let lastMeasuredW = 0;
    let lastMeasuredH = 0;
    const update = (force = false) => {
      const stageEl = outer?.parentElement || selfBar?.parentElement;
      const curW = stageEl?.clientWidth || outer?.clientWidth || selfBar?.clientWidth || 0;
      const curH = stageEl?.clientHeight || outer?.clientHeight || 0;
      if (!force && curW > 0 && curW === lastMeasuredW && curH === lastMeasuredH) {
        return;
      }
      lastMeasuredW = curW;
      lastMeasuredH = curH;
      let nextScale = this.lastLayoutCache?.rvScale ?? '';
      if (outer && board) {
        const w = outer.clientWidth;
        const hh = outer.clientHeight;
        if (w > 0 && hh > 0) {
          const bw = this.uiMinimal ? 572 : 700;
          const bh = this.uiMinimal ? 530 : 610;
          const scale = Math.min(w / bw, hh / bh, this.uiMinimal ? 1.85 : 1.38);
          nextScale = scale.toFixed(4);
          board.style.setProperty('--rv-scale', nextScale);
        }
      }
      if (selfBar && g) {
        const sw = selfBar.clientWidth;
        if (sw > 0) {
          const melds = g.melds[h] || [];
          const handLen = g.hands[h]?.length || 13;
          const stageW = curW || sw;
          const stageH = curH || window.innerHeight || 620;
          const isMobilePort = stageW <= 520 && stageW < stageH;
          const isWidePort = stageW > 520 && stageW / Math.max(1, stageH) < 0.85;
          const isShortLand = stageH <= 560 && stageW > stageH;
          stageEl?.classList.toggle('is-mobile-portrait', isMobilePort);
          stageEl?.classList.toggle('is-wide-portrait', isWidePort);
          stageEl?.classList.toggle('is-short-landscape', isShortLand);
          if (this.tilt3d) {
            const lockedTiles = Math.max(handLen, Math.max(2, 14 - melds.length * 3));
            const lay3d = compute3DSelfHandLayout(stageW, stageH, melds.length, lockedTiles);
            const hdWStr = `${lay3d.hdW}px`;
            const mlWStr = `${Math.max(20, Math.round(lay3d.hdW * 0.65))}px`;
            const shiftXStr = `${Math.round(lay3d.offsetX)}px`;
            const bottomPxStr = `${lay3d.bottomOffsetPx}px`;
            const handHPxStr = `${Math.ceil(lay3d.hdW * 1.36 + 22)}px`;
            const dockBottomPxStr = lay3d.dockBottomPx > 0 ? `${lay3d.dockBottomPx}px` : '';
            const compact = lay3d.hdW <= 38;
            selfBar.style.setProperty('--hd-w', hdWStr);
            selfBar.style.setProperty('--ml-w', mlWStr);
            selfBar.style.setProperty('--pr-3d-hand-shift-x', shiftXStr);
            selfBar.style.setProperty('--pr-3d-hand-bottom-px', bottomPxStr);
            stageEl?.style.setProperty('--pr-3d-hand-bottom-px', bottomPxStr);
            stageEl?.style.setProperty('--pr-3d-hand-h-px', handHPxStr);
            if (dockBottomPxStr) {
              stageEl?.style.setProperty('--pr-3d-dock-bottom-px', dockBottomPxStr);
            } else {
              stageEl?.style.removeProperty('--pr-3d-dock-bottom-px');
            }
            selfBar.classList.toggle('is-compact-hand', compact);
            this.lastLayoutCache = {
              sig: layoutSig,
              isMobilePort,
              isWidePort,
              isShortLand,
              rvScale: nextScale,
              hdW: hdWStr,
              mlW: mlWStr,
              shiftX: shiftXStr,
              bottomPx: bottomPxStr,
              handHPx: handHPxStr,
              dockBottomPx: dockBottomPxStr,
              compact,
            };
          } else {
            selfBar.style.setProperty('--pr-3d-hand-shift-x', '0px');
            selfBar.style.setProperty('--pr-3d-hand-bottom-px', '0px');
            stageEl?.style.setProperty('--pr-3d-hand-bottom-px', '0px');
            stageEl?.style.removeProperty('--pr-3d-dock-bottom-px');
            const layoutHandLen = Math.max(handLen, Math.max(2, 14 - melds.length * 3));
            const vh = Math.min(window.innerHeight || 800, stageH || 800);
            const maxTileW = isShortLand || vh <= 560
              ? Math.max(34, Math.min(72, Math.floor(vh * 0.158)))
              : isWidePort
                ? Math.min(78, Math.floor((stageW - 24) / 14.12))
                : (this.uiMinimal ? 60 : 54);
            const rowCap = isWidePort
              ? stageW
              : Math.min(sw, isShortLand && (this.isImmersive || this.isFullscreen) ? 1040 : 920);
            const meldReservePx = melds.length > 0 ? 18 : 0;
            const { hdW, mlW, compact } = computeHandTileWidths(
              Math.max(240, rowCap - meldReservePx),
              0,
              layoutHandLen,
              melds,
              0,
              true,
              maxTileW,
              isMobilePort || isShortLand || isWidePort,
            );
            const hdWStr = `${hdW}px`;
            const mlWStr = `${mlW}px`;
            selfBar.style.setProperty('--hd-w', hdWStr);
            selfBar.style.setProperty('--ml-w', mlWStr);
            selfBar.classList.toggle('is-compact-hand', compact);
            const sbH = selfBar.offsetHeight;
            if (sbH > 0) stageEl?.style.setProperty('--pr-2d-selfbar-h', `${sbH}px`);
            this.lastLayoutCache = {
              sig: layoutSig,
              isMobilePort,
              isWidePort,
              isShortLand,
              rvScale: nextScale,
              hdW: hdWStr,
              mlW: mlWStr,
              shiftX: '0px',
              bottomPx: '0px',
              handHPx: '',
              dockBottomPx: '',
              compact,
            };
          }
        }
      }
      if (this.tilt3d) {
        this.table3dRenderer?.scheduleDraw();
      }
    };
    // Skip redundant synchronous layout reflows when viewport & hand dimensions haven't changed since last turn!
    const cacheHit = Boolean(this.lastLayoutCache && this.lastLayoutCache.sig === layoutSig);
    const stageElInitRef = outer?.parentElement || selfBar?.parentElement || null;
    if (!cacheHit) {
      update(true);
    } else if (stageElInitRef) {
      lastMeasuredW = stageElInitRef.clientWidth;
      lastMeasuredH = stageElInitRef.clientHeight;
    }
    this.resizeObs = new ResizeObserver(() => update(false));
    const stageElObs = outer?.parentElement || selfBar?.parentElement;
    if (stageElObs) this.resizeObs.observe(stageElObs);
    this.resizeHandler = () => {
      update(true);
      window.setTimeout(() => update(true), 160);
    };
    window.addEventListener('resize', this.resizeHandler);
    window.addEventListener('orientationchange', this.resizeHandler);
  }

  private syncPoolDefaults(): void {
    let opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    if (opts.length === 0) {
      const other: GameMode = this.mode === '4p' ? '3p' : '4p';
      const otherOpts = buildLiveAiOptions(this.cb.getModels(), other);
      if (otherOpts.length > 0) {
        this.mode = other;
        opts = otherOpts;
      }
    }
    const valid = new Set(opts.map((o) => o.key));
    const preferredPrism =
      opts.find((o) => o.model.engine === 'prism' && o.modelVersion.toLowerCase() === 'epsilon-prism-v4-balance') ||
      opts.find((o) => o.model.engine === 'prism' && isPrismV4Version(o.modelVersion, this.mode)) ||
      opts.find((o) => o.model.engine === 'prism');
    const webFastDefault = !isNativeApp() || this.isMobileLiveDevice() ? preferredPrism : undefined;
    for (let i = 0; i < 3; i++) {
      if (this.randomBotKeys[i] !== 'random' && !valid.has(this.randomBotKeys[i])) {
        this.randomBotKeys[i] = 'random';
      }
      if (!this.hasSavedLobbyPrefs && webFastDefault && this.randomBotKeys[i] === 'random') {
        this.randomBotKeys[i] = webFastDefault.key;
      }
    }
    for (const rel of ['shimocha', 'toimen', 'kamicha'] as const) {
      if (this.customSeatKeys[rel] !== 'random' && !valid.has(this.customSeatKeys[rel])) {
        this.customSeatKeys[rel] = 'random';
      }
      if (!this.hasSavedLobbyPrefs && webFastDefault && this.customSeatKeys[rel] === 'random') {
        this.customSeatKeys[rel] = webFastDefault.key;
      }
    }
    if (this.coachModelKey !== 'auto' && !valid.has(this.coachModelKey)) {
      this.coachModelKey = 'auto';
    }
  }

  private isMobileLiveDevice(): boolean {
    return isMobileDevice();
  }

  private resolveCoachOption(opts: LiveAiOption[]): LiveAiOption | null {
    if (!opts.length) return null;
    if (this.coachModelKey !== 'auto') {
      const found = opts.find((o) => o.key === this.coachModelKey);
      if (found) return found;
    }
    // On mobile (Android / touch phones) and web browsers, default to lightweight Prism/PxR
    // so live play stays silky-smooth at 60fps (Miai is much heavier on mobile).
    // On desktop native apps (Windows), keep Miai B first.
    if (this.isMobileLiveDevice() || !isNativeApp()) {
      return (
        opts.find((o) => o.model.engine === 'prism') ||
        opts.find((o) => o.model.engine === 'pxr') ||
        opts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ||
        opts.find((o) => o.model.engine === 'miai') ||
        opts[0]
      );
    }
    return (
      opts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ||
      opts.find((o) => o.model.engine === 'miai') ||
      opts.find((o) => o.model.engine === 'prism') ||
      opts[0]
    );
  }

  private pickDistinctRandom(opts: LiveAiOption[], usedKeys: Set<string>): LiveAiOption {
    const pool = filterRandomOpponentPool(opts, this.mode, this.excludeMiaiInRandom);
    const unused = pool.filter((o) => !usedKeys.has(o.key));
    const src = unused.length > 0 ? unused : pool;
    const chosen = src[Math.floor(Math.random() * src.length)];
    usedKeys.add(chosen.key);
    return chosen;
  }

  private async startMatch(): Promise<void> {
    const opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    if (!opts.length) {
      this.cb.showToast(`${this.mode.toUpperCase()} 로컬 모델이 없습니다. 먼저 모델을 등록해 주세요.`);
      return;
    }

    const token = ++this.matchToken;
    this.aiPool.close();
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.pendingCoachEval = null;
    this.lastCoachFeedback = null;
    this.clearCoachFlash();
    this.lastCallPromptKey = '';
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;
    this.coachCombo = 0;
    this.noCall = false;
    this.autoDiscard = false;
    this.manualHandOrder = [];
    this.manualOrderRoundKey = '';
    this.activeMatchId = `live_${this.mode}_${Date.now()}`;
    this.activeMatchCreatedAt = Date.now();
    this.lastAudioRoundRef = null;
    this.lastAudioEventIdx = 0;
    this.lastDrawnAnimKey = '';
    this.lastDrawnAnimStartedAt = 0;
    this.hidePendingHumanDraw = false;
    this.undoStack = [];
    this.pausedForMemo = false;
    this.memoSheetOpen = false;
    this.firstRunGuideOpen = false;
    this.bookmarkToastVisible = false;
    this.endReviewSelectedVersions.clear();
    this.showMatchFinalDialog = false;
    this.tenpaiHelpOpen = false;
    this.returnToViewerAfterPlayOn = false;
    this.lastPlayOnOpts = null;
    playAudio.preloadVoices();

    const pnum = this.mode === '3p' ? 3 : 4;
    if (this.humanSeatChoice === 'east') this.humanSeat = 0;
    else if (this.humanSeatChoice === 'south') this.humanSeat = 1;
    else if (this.humanSeatChoice === 'west') this.humanSeat = 2;
    else if (this.humanSeatChoice === 'north' && pnum === 4) this.humanSeat = 3;
    else this.humanSeat = Math.floor(Math.random() * pnum);

    const usedKeys = new Set<string>();
    const seatAiMap = new Map<number, LiveAiOption>();
    const relSlots: Array<{ rel: 'shimocha' | 'toimen' | 'kamicha'; offset: number }> =
      this.mode === '3p'
        ? [
            { rel: 'shimocha', offset: 1 },
            { rel: 'kamicha', offset: 2 },
          ]
        : [
            { rel: 'shimocha', offset: 1 },
            { rel: 'toimen', offset: 2 },
            { rel: 'kamicha', offset: 3 },
          ];

    if (this.assignMode === 'random') {
      const botCount = relSlots.length;
      const chosenBots: LiveAiOption[] = [];
      for (let i = 0; i < botCount; i++) {
        const k = this.randomBotKeys[i];
        if (k && k !== 'random') {
          const hit = opts.find((o) => o.key === k);
          if (hit) usedKeys.add(hit.key);
        }
      }
      for (let i = 0; i < botCount; i++) {
        const k = this.randomBotKeys[i];
        const hit = k && k !== 'random' ? opts.find((o) => o.key === k) : undefined;
        chosenBots.push(hit ?? this.pickDistinctRandom(opts, usedKeys));
      }
      for (let i = chosenBots.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [chosenBots[i], chosenBots[j]] = [chosenBots[j], chosenBots[i]];
      }
      for (let i = 0; i < relSlots.length; i++) {
        const seat = (this.humanSeat + relSlots[i].offset) % pnum;
        seatAiMap.set(seat, chosenBots[i]);
      }
    } else {
      for (const slot of relSlots) {
        const k = this.customSeatKeys[slot.rel];
        if (k && k !== 'random') {
          const hit = opts.find((o) => o.key === k);
          if (hit) usedKeys.add(hit.key);
        }
      }
      for (const slot of relSlots) {
        const seat = (this.humanSeat + slot.offset) % pnum;
        const wantKey = this.customSeatKeys[slot.rel];
        const chosen =
          (wantKey && wantKey !== 'random' ? opts.find((o) => o.key === wantKey) : undefined) ??
          this.pickDistinctRandom(opts, usedKeys);
        seatAiMap.set(seat, chosen);
      }
    }

    const needCoach = this.liveCoachMode !== 'off' || this.showDangerBar;
    const coachOpt = needCoach ? this.resolveCoachOption(opts) : null;
    this.coachOptActive = coachOpt;
    this.activeSeatOptionKeys = {};
    for (const [s, opt] of seatAiMap.entries()) {
      this.activeSeatOptionKeys[s] = opt.key;
    }
    this.activeCoachOptionKey = coachOpt ? coachOpt.key : null;
    this.savedCheckpoint = null;
    void clearLiveMatchCheckpoint().catch(() => {});

    const playerName = this.cb.getPlayerName() || '나';
    const seatConfigs: LiveSeatConfig[] = Array.from({ length: pnum }, (_, s) => {
      if (s === this.humanSeat) {
        return { seat: s, name: playerName, isHuman: true };
      }
      const ai = seatAiMap.get(s)!;
      return {
        seat: s,
        name: ai.shortLabel,
        isHuman: false,
        modelLabel: ai.shortLabel,
        modelVersion: ai.modelVersion,
      };
    });

    this.loadingStatus = 'AI 모델 워커 준비 중…';
    this.loadingProgress = 4;
    this.render();

    try {
      this.lastPoolInitOpts = {
        mode: this.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: new Map(seatAiMap),
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
      };
      await this.aiPool.initForMatch({
        mode: this.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: seatAiMap,
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
        onStatus: (msg, pct) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = msg;
          if (typeof pct === 'number') this.loadingProgress = Math.max(4, Math.min(100, pct));
          this.render();
        },
      });
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.loadingProgress = 100;
      this.game = new RiichiLiveGame({
        mode: this.mode,
        matchLength: this.matchLength,
        allowWestExtension: this.allowWestExtension,
        seatConfigs,
      });
      this.beginDiagSession('match_start', this.mode, this.matchLength, seatAiMap, coachOpt);
      this.persistActiveCheckpoint();
      if (!this.hasSeenFirstRunGuide()) {
        this.firstRunGuideOpen = true;
        this.pausedForMemo = true;
        this.render();
      } else {
        this.render();
        void this.driveGameLoop(token);
      }
    } catch (err) {
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = null;
      this.cb.showToast(err instanceof Error ? err.message : String(err));
      this.render();
    }
  }

  private async resumeSavedMatch(): Promise<void> {
    const cp = this.savedCheckpoint ?? (await loadLiveMatchCheckpoint());
    if (!cp || !cp.snapshot || cp.snapshot.phase === 'match_end') {
      this.cb.showToast('이어할 수 있는 진행 중인 대국이 없습니다.');
      this.savedCheckpoint = null;
      this.render();
      return;
    }
    const snap = cp.snapshot;
    const opts = buildLiveAiOptions(this.cb.getModels(), snap.mode);
    if (!opts.length) {
      this.cb.showToast(`${snap.mode.toUpperCase()} 로컬 모델이 없어 대국을 이어할 수 없습니다.`);
      return;
    }

    const token = ++this.matchToken;
    this.aiPool.close();
    this.mode = snap.mode;
    this.matchLength = snap.matchLength;
    this.allowWestExtension = snap.allowWestExtension;
    this.humanSeat = cp.human_seat;
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.pendingCoachEval = null;
    this.lastCoachFeedback = null;
    this.clearCoachFlash();
    this.lastCallPromptKey = '';
    this.coachJudged = cp.coach_judged || 0;
    this.coachMatches = cp.coach_matches || 0;
    this.coachBlunders = cp.coach_blunders || 0;
    this.coachCombo = 0;
    this.noCall = false;
    this.autoDiscard = false;
    this.manualHandOrder = [];
    this.manualOrderRoundKey = '';
    this.activeMatchId = cp.match_id;
    this.activeMatchCreatedAt = cp.created_at;
    this.lastDrawnAnimKey = '';
    playAudio.preloadVoices();

    const pnum = snap.mode === '3p' ? 3 : 4;
    const seatAiMap = new Map<number, LiveAiOption>();
    const usedKeys = new Set<string>();
    this.activeSeatOptionKeys = {};
    for (let s = 0; s < pnum; s++) {
      if (s === this.humanSeat) continue;
      const savedKey = cp.seat_option_keys?.[s];
      const hit = savedKey ? opts.find((o) => o.key === savedKey) : undefined;
      const chosen = hit ?? this.pickDistinctRandom(opts, usedKeys);
      usedKeys.add(chosen.key);
      seatAiMap.set(s, chosen);
      this.activeSeatOptionKeys[s] = chosen.key;
    }

    if (!this.hasSavedLobbyPrefs && (cp.live_coach_mode === 'off' || cp.live_coach_mode === 'after' || cp.live_coach_mode === 'always')) {
      this.liveCoachMode = cp.live_coach_mode;
    }
    const needCoach = this.liveCoachMode !== 'off' || this.showDangerBar;
    const coachOpt = needCoach
      ? (cp.coach_option_key ? opts.find((o) => o.key === cp.coach_option_key) : undefined) ??
        this.resolveCoachOption(opts)
      : null;
    this.coachOptActive = coachOpt;
    this.activeCoachOptionKey = coachOpt ? coachOpt.key : null;

    this.loadingStatus = '저장된 대국 불러오는 중…';
    this.loadingProgress = 4;
    this.tenpaiHelpOpen = false;
    this.returnToViewerAfterPlayOn = false;
    this.lastPlayOnOpts = null;
    this.render();

    try {
      this.lastPoolInitOpts = {
        mode: snap.mode,
        eastOnly: snap.matchLength === 'east',
        seatOptions: new Map(seatAiMap),
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
      };
      await this.aiPool.initForMatch({
        mode: snap.mode,
        eastOnly: snap.matchLength === 'east',
        seatOptions: seatAiMap,
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
        onStatus: (msg, pct) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = msg;
          if (typeof pct === 'number') this.loadingProgress = Math.max(4, Math.min(100, pct));
          this.render();
        },
      });
      if (token !== this.matchToken) return;

      this.loadingStatus = '';
      this.loadingProgress = 100;
      const completedRounds = decodeCheckpointCompletedRounds(cp);
      const restored = RiichiLiveGame.fromSnapshot(snap, completedRounds);
      this.game = restored;
      this.beginDiagSession('match_resume', snap.mode, snap.matchLength, seatAiMap, coachOpt);
      this.lastAudioRoundRef = restored.roundEvents[0] ?? null;
      this.lastAudioEventIdx = restored.roundEvents.length;
      if (restored.phase === 'round_end' || restored.phase === 'match_end') {
        this.roundRevealStage = 'dialog';
      }
      this.render();
      void this.driveGameLoop(token);
    } catch (err) {
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = null;
      this.cb.showToast(`대국 이어하기 실패: ${err instanceof Error ? err.message : String(err)}`);
      this.render();
    }
  }

  private async sleep(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise((r) => window.setTimeout(r, ms));
  }

  private async ensureLiveCoach(token: number): Promise<boolean> {
    if (!this.game) return false;
    if (this.coachOptActive) return true;
    const opts = buildLiveAiOptions(this.cb.getModels(), this.game.mode);
    const chosen = this.resolveCoachOption(opts);
    if (!chosen) {
      this.cb.showToast('실시간 평가에 사용할 로컬 모델이 없습니다.');
      return false;
    }
    this.coachLoading = true;
    this.render();
    try {
      await this.aiPool.ensureCoachRunner({
        seat: this.humanSeat,
        option: chosen,
        mode: this.game.mode,
        eastOnly: this.matchLength === 'east',
      });
      if (token !== this.matchToken) return false;
      this.coachOptActive = chosen;
      return true;
    } catch (err) {
      this.cb.showToast(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.coachLoading = false;
      if (token === this.matchToken) this.render();
    }
  }

  private async refreshHumanCoach(token: number): Promise<void> {
    if (!this.game) return;
    const needCoach = this.liveCoachMode !== 'off' || this.showDangerBar;
    if (!needCoach) return;
    const g = this.game;
    const isHumanDecision =
      (g.phase === 'own_turn' && g.currentActor === this.humanSeat) ||
      (g.phase === 'reaction' && g.getLegalActions(this.humanSeat).length > 1);
    if (!isHumanDecision) return;

    if (!this.coachOptActive) {
      const ok = await this.ensureLiveCoach(token);
      if (!ok || token !== this.matchToken || !this.game) return;
    }
    const gNow = this.game;
    const stillHumanDecision =
      (gNow.phase === 'own_turn' && gNow.currentActor === this.humanSeat) ||
      (gNow.phase === 'reaction' && gNow.getLegalActions(this.humanSeat).length > 1);
    if (!stillHumanDecision) return;

    const roundKey = `${gNow.roundNo}:${gNow.honba}`;
    const eventLen = gNow.roundEvents.length;
    const evalKey = `${roundKey}:${eventLen}`;
    if (this.currentCoachEval && this.currentCoachEvalKey === evalKey) {
      return;
    }

    let promise: Promise<HumanCoachEval | null>;
    if (this.pendingCoachEval && this.pendingCoachEval.key === evalKey) {
      promise = this.pendingCoachEval.promise;
    } else {
      // Visual-first scheduling: if coach is heavy Miai, let the 130ms draw-slide animation finish
      // at uncontested 60fps before launching Miai inference!
      if (this.coachOptActive?.model.engine === 'miai') {
        const drawRemMs = 140 - (performance.now() - this.lastDrawnAnimStartedAt);
        if (drawRemMs > 0) {
          await this.sleep(drawRemMs);
          if (token !== this.matchToken || !this.game) return;
          if (`${this.game.roundNo}:${this.game.honba}:${this.game.roundEvents.length}` !== evalKey) return;
        }
      }
      promise = this.aiPool.evaluateHumanTurn(
        roundKey,
        gNow.roundEvents.slice(),
        this.showDangerBar,
      );
      this.pendingCoachEval = { key: evalKey, promise };
    }

    const evalRes = await promise;
    if (this.pendingCoachEval?.promise === promise) {
      this.pendingCoachEval = null;
    }
    if (token !== this.matchToken || !this.game) return;
    const curKey = `${this.game.roundNo}:${this.game.honba}:${this.game.roundEvents.length}`;
    if (curKey !== evalKey) return;

    // Store immediately BEFORE any UI delay so fast discards in 'after' mode always have the result!
    this.currentCoachEval = evalRes;
    this.currentCoachEvalKey = evalKey;

    // In 'after' mode without danger bars, nothing on-screen changes until the player discards:
    // skip the sleep and skip a full innerHTML rebuild (huge mobile FPS boost!).
    if (this.liveCoachMode !== 'always' && !this.showDangerBar) {
      return;
    }
    // Always patch hand probability bars, danger bars, AND action button AI bars in place
    // so tapping Riichi declaration tiles or Tsumo/Call buttons NEVER gets cancelled by an innerHTML rebuild!
    if (
      this.game.phase === 'own_turn' &&
      this.game.currentActor === this.humanSeat &&
      this.patchHandCoachBarsInPlace(evalRes)
    ) {
      return;
    }
    if (this.game.phase === 'reaction' && this.patchActionCoachBarsInPlace(evalRes)) {
      return;
    }
    const animRemMs = 155 - (performance.now() - this.lastDrawnAnimStartedAt);
    if (animRemMs > 0) {
      await this.sleep(animRemMs);
      if (token !== this.matchToken || !this.game) return;
      if (`${this.game.roundNo}:${this.game.honba}:${this.game.roundEvents.length}` !== evalKey) return;
    }
    if (this.activeStagePointers.size > 0) {
      this.deferredCoachRenderPending = true;
      return;
    }
    this.render();
  }

  /**
   * Patches AI % bars directly inside existing `.pr-play-act-btn` elements without tearing down
   * buttons mid-tap (prevents mobile touch taps on 쯔모 / 리치 / 론 / 취소 from being dropped!).
   */
  private patchActionCoachBarsInPlace(evalRes: HumanCoachEval | null): boolean {
    if (!this.container || !evalRes?.candidates?.length) return false;
    const actionBarBtns = this.container.querySelectorAll<HTMLButtonElement>('.pr-play-act-btn');
    if (!actionBarBtns.length) return true;
    if (this.liveCoachMode !== 'always') return true;

    const cands = evalRes.candidates;
    actionBarBtns.forEach((btn) => {
      const exact = btn.dataset.playExact || undefined;
      const probGroup = (btn.dataset.playProbGroup || undefined) as
        | 'chi'
        | 'pon'
        | 'riichi'
        | 'kan'
        | 'ankan'
        | 'kakan'
        | 'daiminkan'
        | 'kita'
        | 'tsumo'
        | 'ron'
        | 'pass'
        | undefined;
      if (!exact && !probGroup) return;
      const info = computeActionButtonProb(cands, { exact, group: probGroup });
      btn.classList.toggle('has-ai', Boolean(info));
      btn.classList.toggle('is-ai-best', Boolean(info?.isBest));
      let aiEl = btn.querySelector<HTMLElement>('.pr-play-act-ai');
      if (!info) {
        aiEl?.remove();
        return;
      }
      const pct = Math.round(info.prob * 100);
      const pctTxt = info.prob > 0 && info.prob < 0.01 ? '<1%' : `${pct}%`;
      if (!aiEl) {
        aiEl = document.createElement('span');
        btn.insertBefore(aiEl, btn.firstChild);
      }
      aiEl.className = `pr-play-act-ai${info.isBest ? ' is-best' : ''}`;
      aiEl.innerHTML = `<span class="pr-play-act-ai-pct">${pctTxt}</span><span class="pr-play-act-ai-track"><span class="pr-play-act-ai-fill" style="width:${pct}%"></span></span>`;
    });
    return true;
  }

  /**
   * Patches AI probability bars, danger bars, and action-button AI bars directly on existing DOM
   * without tearing down `innerHTML` — prevents drawn-tile flicker AND prevents mobile touch taps
   * on Riichi declaration tiles or Tsumo buttons from being swallowed mid-tap!
   */
  private patchHandCoachBarsInPlace(evalRes: HumanCoachEval | null): boolean {
    if (!this.container || !evalRes?.candidates?.length) return false;
    const handBtns = this.container.querySelectorAll<HTMLButtonElement>('[data-play-hand-tile]');
    if (!handBtns.length) return false;

    const { probByTile: liveProbByTile, bestTile: liveBestTile } = buildHandTileProbMap(
      evalRes.candidates,
      this.riichiSelectMode,
    );

    const handDealInMap = this.showDangerBar ? evalRes.handDealIn : undefined;
    const oppDangerFallback = this.showDangerBar ? evalRes.oppDanger : undefined;
    const lookupDealIn = (tile: string): number | null => {
      if (!this.showDangerBar) return null;
      const direct = handDealInMap?.[tile] ?? handDealInMap?.[tile.replace('r', '')];
      if (direct != null && Number.isFinite(direct)) return Math.max(0, Math.min(1, direct));
      const arr = oppDangerFallback?.[tile] ?? oppDangerFallback?.[tile.replace('r', '')];
      if (!arr || !arr.length) return null;
      let safe = 1;
      for (const v of arr) safe *= 1 - Math.max(0, Math.min(1, v));
      return Math.max(0, Math.min(1, 1 - safe));
    };

    const hasAnyDanger = Boolean(
      this.showDangerBar &&
        ((handDealInMap && Object.keys(handDealInMap).length > 0) ||
          (oppDangerFallback && Object.keys(oppDangerFallback).length > 0)),
    );
    // If danger bars weren't in the initial DOM yet (missing .rv-di-under slots), allow fallback render only if not actively touching
    if (hasAnyDanger && !this.container.querySelector('.rv-di-under')) {
      return false;
    }

    handBtns.forEach((btn) => {
      const t = btn.dataset.playHandTile || '';
      if (!t) return;
      if (this.liveCoachMode === 'always') {
        const prob = liveProbByTile.get(t) ?? liveProbByTile.get(t.replace('r', '')) ?? 0;
        const probPct = Math.round(prob * 100);
        const barH = probPct >= 1 ? Math.max(2, Math.round(Math.min(1, prob) * 34)) : 0;
        const isBest = Boolean(liveBestTile && liveBestTile === t);
        btn.classList.toggle('is-ai-best', isBest);
        const barEl = btn.querySelector<HTMLElement>('.pr-play-prob-bar');
        if (barEl) {
          barEl.classList.remove('is-idle');
          barEl.classList.toggle('is-best', isBest);
          barEl.innerHTML =
            probPct >= 1
              ? `<span class="pr-play-prob-lbl">${probPct}%</span><span class="pr-play-prob-fill" style="height:${barH}px"></span>`
              : '';
        }
      }
      if (this.showDangerBar) {
        const diEl = btn.querySelector<HTMLElement>('.rv-di-under');
        if (diEl) {
          const diVal = lookupDealIn(t);
          if (diVal == null) {
            diEl.className = 'rv-di-under is-empty';
            diEl.innerHTML = '';
            diEl.removeAttribute('title');
          } else {
            const diTone =
              diVal > 0.75
                ? 'is-lethal'
                : diVal > 0.5
                  ? 'is-critical'
                  : diVal > 0.25
                    ? 'is-extreme'
                    : diVal >= 0.1
                      ? 'is-high'
                      : diVal >= 0.04
                        ? 'is-mid'
                        : 'is-low';
            let tracksHtml = '';
            if (diVal <= 0.25) {
              const w1 = diVal <= 0.0005 ? 0 : Math.min(100, Math.max(4, (diVal / 0.25) * 100));
              tracksHtml = `<span class="rv-di-track"><span class="rv-di-fill ${diTone}" style="width:${w1.toFixed(1)}%"></span></span>`;
            } else if (diVal <= 0.5) {
              const w2 = Math.min(100, Math.max(6, ((diVal - 0.25) / 0.25) * 100));
              tracksHtml =
                `<span class="rv-di-track"><span class="rv-di-fill is-high" style="width:100%"></span></span>` +
                `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:${w2.toFixed(1)}%"></span></span>`;
            } else if (diVal <= 0.75) {
              const w3 = Math.min(100, Math.max(6, ((diVal - 0.5) / 0.25) * 100));
              const edge3 = w3 < 99.5 ? ' is-edge' : '';
              tracksHtml =
                `<span class="rv-di-track is-base-red"><span class="rv-di-fill is-critical${edge3}" style="width:${w3.toFixed(1)}%"></span></span>` +
                `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:100%"></span></span>`;
            } else {
              const w4 = Math.min(100, Math.max(6, ((diVal - 0.75) / 0.25) * 100));
              const edge4 = w4 < 99.5 ? ' is-edge' : '';
              tracksHtml =
                `<span class="rv-di-track"><span class="rv-di-fill is-critical" style="width:100%"></span></span>` +
                `<span class="rv-di-track is-second is-base-crimson"><span class="rv-di-fill is-lethal${edge4}" style="width:${w4.toFixed(1)}%"></span></span>`;
            }
            const pctNum = Math.max(0, Math.min(1, diVal)) * 100;
            const diPctTxt =
              pctNum < 0.05 ? '0%' : pctNum >= 10 ? `${Math.round(pctNum)}%` : `${pctNum.toFixed(1)}%`;
            diEl.className = `rv-di-under ${diTone}`;
            diEl.title = `방총률 ${diPctTxt}`;
            diEl.innerHTML = `<span class="rv-di-tracks">${tracksHtml}</span><span class="rv-di-pct">${esc(diPctTxt)}</span>`;
          }
        }
      }
    });
    this.patchActionCoachBarsInPlace(evalRes);
    return true;
  }

  private seatDegFor(seat: number): number {
    const g = this.game;
    if (!g) return 0;
    const rel = (seat - this.humanSeat + g.players) % g.players;
    if (rel === 0) return 0;
    if (rel === 1) return -90;
    if (g.players === 4 && rel === 2) return 180;
    return 90;
  }

  private getGapPauseMs(): number {
    if (this.aiPace === 'instant') return 0;
    if (this.aiPace === 'fast') return 115;
    if (this.aiPace === 'slow') return 255;
    return 185;
  }

  private getFlightDurationMs(): number {
    if (this.aiPace === 'instant' || this.visualMode !== 'motion') return 0;
    if (this.aiPace === 'fast') return 155;
    if (this.aiPace === 'slow') return 285;
    return 220;
  }

  private pushCallShout(
    seat: number,
    kind: 'chi' | 'pon' | 'kan' | 'riichi' | 'kita' | 'win',
    text: string,
    durationMs = 820,
  ): void {
    const id = ++this.shoutSeq;
    const startedAt = performance.now();
    // Keep at most one active shout per seat (replace old one cleanly)
    this.activeShouts = this.activeShouts.filter((s) => s.seat !== seat);
    this.activeShouts.push({ seat, kind, text, id, startedAt, durationMs });
    const prevTimer = this.shoutTimers.get(seat);
    if (prevTimer !== undefined) window.clearTimeout(prevTimer);
    const tid = window.setTimeout(() => {
      this.shoutTimers.delete(seat);
      const before = this.activeShouts.length;
      this.activeShouts = this.activeShouts.filter((s) => s.id !== id);
      if (this.activeShouts.length !== before && this.container) {
        this.container.querySelector(`[data-play-shout-id="${id}"]`)?.remove();
      }
    }, durationMs);
    this.shoutTimers.set(seat, tid);
  }

  private captureSelfHandRects(): Map<string, DOMRect> {
    const out = new Map<string, DOMRect>();
    if (!this.container) return out;
    this.container.querySelectorAll<HTMLElement>('[data-play-hand-key]').forEach((el) => {
      const k = el.dataset.playHandKey;
      if (k) out.set(k, el.getBoundingClientRect());
    });
    return out;
  }

  private captureOppHandRects(seat: number): Map<string, DOMRect> {
    const out = new Map<string, DOMRect>();
    if (!this.container) return out;
    this.container.querySelectorAll<HTMLElement>(`[data-opp-seat="${seat}"][data-opp-key]`).forEach((el) => {
      const k = el.dataset.oppKey;
      if (k) out.set(k, el.getBoundingClientRect());
    });
    return out;
  }

  private flushPendingFlight(): void {
    const fl = this.pendingFlight;
    this.pendingFlight = null;
    if (!fl || !this.container || typeof document === 'undefined' || fl.durationMs <= 0) return;

    // In 3D mode, animate the curved flight natively on the 3D Canvas with real Z-altitude & ground shadow!
    if (this.tilt3d && this.game) {
      const seatDir: Table3DSeatState['dir'] =
        fl.seatDeg === 0 ? 'bottom' : fl.seatDeg === -90 ? 'right' : fl.seatDeg === 180 ? 'top' : 'left';
      const visRv = (this.game.rivers[fl.seat] || []).filter((r) => !r.called);
      const riverIdx = Math.max(0, visRv.length - 1);
      const hasPriorRiichi = visRv.slice(0, riverIdx).some((r) => r.riichi);
      const isTedashiFlight = Boolean(this.tedashiGap && this.tedashiGap.seat === fl.seat);
      const slotIdx = isTedashiFlight ? this.tedashiGap!.gapIdx : (this.game.hands[fl.seat]?.length || 13);
      this.table3dFlight = {
        seatDir,
        tile: fl.tile,
        isRiichi: fl.isRiichi,
        fromWorld: getHandSlotWorldPos(seatDir, slotIdx, !isTedashiFlight),
        toWorld: getRiverTileWorldPos(seatDir, riverIdx, hasPriorRiichi, fl.isRiichi),
        startedAt: performance.now(),
        durationMs: Math.max(200, fl.durationMs),
        riverIdx,
      };
      return;
    }

    const target = this.container.querySelector<HTMLElement>(
      fl.targetSelector || `[data-river-seat="${fl.seat}"][data-river-last="1"]`,
    );
    if (!target) return;
    const toRect = target.getBoundingClientRect();
    if (toRect.width <= 0 || toRect.height <= 0) return;

    // On ±90deg rotated seats (상가/하가) or Riichi discards, getBoundingClientRect() is landscape (H×W).
    // Always size the unrotated flying tile to portrait (shortSide × longSide) so rotate(seatDeg) aligns 1:1!
    const shortSide = Math.min(toRect.width, toRect.height);
    const longSide = Math.max(toRect.width, toRect.height);
    const flyW = shortSide;
    const flyH = this.tilt3d ? Math.round((shortSide * 46) / 35) : longSide;

    const flyEl = document.createElement('div');
    flyEl.className = `pr-play-fly-tile${this.tilt3d ? ' is-fly-3d' : ''}`;
    flyEl.style.width = `${flyW}px`;
    flyEl.style.height = `${flyH}px`;
    flyEl.innerHTML = renderViewerTile(fl.tile, 'rv', 'is-fly-inner');
    const innerTile = flyEl.querySelector<HTMLElement>('.mj-tile-svg');
    if (innerTile) {
      innerTile.style.width = '100%';
      innerTile.style.height = '100%';
    }

    const frames = computeCurvedFlightKeyframes(
      fl.fromRect,
      {
        left: toRect.left + (toRect.width - flyW) / 2,
        top: toRect.top + (toRect.height - flyH) / 2,
        width: flyW,
        height: flyH,
      },
      {
        seatDeg: fl.seatDeg,
        isRiichi: fl.isRiichi,
        tilt3d: this.tilt3d,
        steps: 10,
      },
    );
    if (frames[0]?.transform) {
      flyEl.style.transform = String(frames[0].transform);
    }

    const flightToken = ++this.active2dFlightSeq;
    this.active2dFlight = { seat: fl.seat, token: flightToken, expiresAt: performance.now() + fl.durationMs + 80 };
    target.classList.add('is-flight-landing');
    document.body.appendChild(flyEl);

    const cleanup = () => {
      if (this.active2dFlight?.token === flightToken) {
        this.active2dFlight = null;
      }
      target.classList.remove('is-flight-landing');
      this.container
        ?.querySelectorAll<HTMLElement>(`[data-river-seat="${fl.seat}"].is-flight-landing`)
        .forEach((el) => el.classList.remove('is-flight-landing'));
      flyEl.remove();
    };
    if (typeof flyEl.animate === 'function') {
      const anim = flyEl.animate(frames, {
        duration: fl.durationMs,
        easing: 'cubic-bezier(0.22, 0.86, 0.36, 1)',
        fill: 'forwards',
      });
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    } else {
      window.setTimeout(cleanup, fl.durationMs);
    }
  }

  private flushPendingFlip(): void {
    const scope = this.pendingFlipScope;
    this.pendingFlipScope = null;
    if (!scope || !this.container || this.visualMode !== 'motion') return;
    const selector =
      scope.kind === 'self'
        ? '[data-play-hand-key]'
        : `[data-opp-seat="${scope.seat}"][data-opp-key]`;
    const els = Array.from(this.container.querySelectorAll<HTMLElement>(selector));
    const oppDeg = scope.kind === 'opp' ? this.seatDegFor(scope.seat) : 0;
    const rad = (-oppDeg * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);

    for (const el of els) {
      const k = scope.kind === 'self' ? el.dataset.playHandKey : el.dataset.oppKey;
      if (!k) continue;
      const before = scope.beforeRects.get(k);
      if (!before) continue;
      const after = el.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      // Slide strictly along the hand's horizontal (local-X) axis — zero Y bounce/drift!
      const localX = scope.kind === 'self' ? dx : dx * cosA - dy * sinA;
      if (Math.abs(localX) < 1) continue;
      if (typeof el.animate === 'function') {
        el.animate(
          [
            { transform: `translate3d(${localX.toFixed(1)}px, 0, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          {
            duration: scope.durationMs,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          },
        );
      }
    }
  }

  private async runRoundEndRevealSequence(token: number): Promise<void> {
    const g = this.game;
    if (!g || !g.lastSettlement || token !== this.matchToken) return;
    const st = g.lastSettlement;

    // Give a clear reading beat after the winning hand & winning tile open on the felt before showing the result plate
    // (clicking anywhere on the reveal layer after a 450ms grace period skips straight to the dialog)
    const revealMs =
      this.aiPace === 'instant'
        ? st.kind === 'hora'
          ? 980
          : 720
        : this.aiPace === 'fast'
          ? st.kind === 'hora'
            ? 1680
            : 1420
          : this.aiPace === 'slow'
            ? st.kind === 'hora'
              ? 2450
              : 2200
            : st.kind === 'hora'
              ? 2050
              : 1800;

    if (st.kind === 'hora' && st.winners?.length) {
      const primaryWin = st.winners[0];
      const isBigHand = st.winners.some((w) => formatWinScoreDisplay(w).isLimitHand);
      playAudio.playHoraImpact(primaryWin.isTsumo ? 'tsumo' : 'ron', isBigHand);
      const shoutMs = Math.min(1320, Math.max(900, revealMs - 480));
      for (const w of st.winners) {
        this.pushCallShout(w.seat, 'win', w.isTsumo ? '쯔모' : '론', shoutMs);
      }
      // On Ron: highlight target's discarded tile on river & open winner's hand directly (no tile-steal flight!)
      this.roundRevealStage = 'hora_reveal';
      const now = performance.now();
      this.table3dRevealStartedAt = now;
      this.table3dImpactShakeAt = now;
      const fxSeat = primaryWin.isTsumo ? primaryWin.seat : primaryWin.target;
      const fxDeg = this.seatDegFor(fxSeat);
      const fxDir: Table3DSeatState['dir'] =
        fxDeg === 0 ? 'bottom' : fxDeg === -90 ? 'right' : fxDeg === 180 ? 'top' : 'left';
      const visRv = (g.rivers[fxSeat] || []).filter((r) => !r.called);
      const rvIdx = Math.max(0, visRv.length - 1);
      const worldOrigin = primaryWin.isTsumo
        ? getHandSlotWorldPos(fxDir, primaryWin.hand13.length, true)
        : getRiverTileWorldPos(
            fxDir,
            rvIdx,
            visRv.slice(0, rvIdx).some((r) => r.riichi),
            Boolean(visRv[rvIdx]?.riichi),
          );
      this.table3dHoraFx = {
        kind: primaryWin.isTsumo ? 'tsumo' : 'ron',
        worldOrigin,
        startedAt: now,
        durationMs: Math.min(1380, Math.max(950, revealMs - 420)),
      };
    } else {
      // Wait a natural beat after the final discard lands on the river before declaring Ryukyoku
      const preRyukyokuMs =
        this.aiPace === 'instant'
          ? 160
          : this.aiPace === 'fast'
            ? 480
            : this.aiPace === 'slow'
              ? 850
              : 680;
      this.roundRevealStage = 'none';
      this.table3dHoraFx = null;
      this.render();
      await this.sleep(preRyukyokuMs);
      if (token !== this.matchToken || !this.game) return;
      playAudio.playRyukyokuWhoosh();
      this.roundRevealStage = 'ryukyoku_reveal';
      this.table3dRevealStartedAt = performance.now();
      this.table3dHoraFx = null;
    }
    this.render();

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(tid);
        if (this.skipRevealResolve === finish) this.skipRevealResolve = null;
        resolve();
      };
      this.skipRevealResolve = finish;
      const tid = window.setTimeout(finish, revealMs);
    });

    if (token !== this.matchToken || !this.game) return;
    this.roundRevealStage = 'dialog';
    this.render();
  }

  private positionHoraFxOnTile(): void {
    if (this.roundRevealStage !== 'hora_reveal' || !this.container || !this.game?.lastSettlement?.winners?.length) {
      return;
    }
    const fxEl = this.container.querySelector<HTMLElement>('.pr-play-hora-fx');
    const layerEl = fxEl?.parentElement;
    if (!fxEl || !layerEl) return;
    const firstW = this.game.lastSettlement.winners[0];
    const isRon = !firstW.isTsumo;
    const tileEl = isRon
      ? this.container.querySelector<HTMLElement>(`[data-river-seat="${firstW.target}"][data-river-last="1"]`)
      : this.container.querySelector<HTMLElement>(
          this.tilt3d
            ? `.rv-board [data-win-drop-seat="${firstW.seat}"]`
            : `[data-win-drop-seat="${firstW.seat}"]`,
        );
    if (!tileEl) return;
    const layerRect = layerEl.getBoundingClientRect();
    const tileRect = tileEl.getBoundingClientRect();
    if (tileRect.width <= 0 || layerRect.width <= 0) return;

    const W = layerRect.width;
    const H = layerRect.height;
    let cx = tileRect.left + tileRect.width / 2 - layerRect.left;
    let cy = tileRect.top + tileRect.height / 2 - layerRect.top;
    // Keep 2D pond strictly inside .rv-board-outer so ripples bounce right off the top edge
    // above the player's 2D hand bar and NEVER bleed into .rv-self-bar!
    cx = Math.max(8, Math.min(W - 8, cx));
    cy = Math.max(8, Math.min(H - 3, cy));
    fxEl.style.left = `${cx.toFixed(1)}px`;
    fxEl.style.top = `${cy.toFixed(1)}px`;

    const isDarkMat = Boolean(
      this.getActiveCustomMatImage() || resolveMatTheme(this.tableMatTheme, this.customMatColor).isDarkMat,
    );
    runHoraPondFx2DCanvas(layerEl, cx, cy, { isRon, isDarkMat, durationMs: 1220 });
  }

  private getPostCallBeatMs(): number {
    if (this.aiPace === 'instant') return 260;
    if (this.aiPace === 'fast') return 440;
    if (this.aiPace === 'normal') return 560;
    if (this.aiPace === 'slow') return 780;
    return 620;
  }

  private preHumanDrawDelayMs(): number {
    if (this.aiPace === 'instant') return 0;
    if (this.aiPace === 'fast') return 75;
    if (this.aiPace === 'normal') return 115;
    if (this.aiPace === 'slow') return 170;
    return 125;
  }

  private async revealPendingHumanDrawIfNeeded(token: number): Promise<boolean> {
    const g = this.game;
    if (!g || token !== this.matchToken) return false;
    const isFreshHumanDraw =
      g.phase === 'own_turn' &&
      g.currentActor === this.humanSeat &&
      !g.afterCall &&
      Boolean(g.drawnTile[this.humanSeat]);
    if (!isFreshHumanDraw) return false;
    const delay = this.preHumanDrawDelayMs();
    if (delay <= 0) return true;
    // First show the opponent's discard cleanly on the river, then draw human's tile after a crisp beat
    this.hidePendingHumanDraw = true;
    this.render();
    await this.sleep(delay);
    this.hidePendingHumanDraw = false;
    return token === this.matchToken;
  }

  private async driveGameLoop(token: number): Promise<void> {
    if (token !== this.matchToken || !this.game) return;
    if (this.driveLoopActive) {
      this.driveLoopRestartNeeded = true;
      logLiveDiag('info', 'loop', 'loop_restart_queued', `reqT=${token}`, this.diagSnap());
      return;
    }
    this.driveLoopActive = true;
    let activeToken = token;
    try {
      while (activeToken === this.matchToken && this.game && !this.pausedForMemo) {
        this.driveLoopRestartNeeded = false;
        await this.driveGameLoopInner(activeToken);
        if (!this.driveLoopRestartNeeded || !this.game || this.pausedForMemo) break;
        // Pick up the latest matchToken so a restart requested after Undo/Resume/Next-Round
        // while the previous token was exiting is NEVER dropped!
        activeToken = this.matchToken;
        logLiveDiag('info', 'loop', 'loop_restart_run', `nextT=${activeToken}`, this.diagSnap());
      }
    } catch (err) {
      console.error('[playView] driveGameLoop error:', err);
      logLiveDiag(
        'error',
        'loop',
        'loop_err',
        err instanceof Error ? err.message : String(err),
        this.diagSnap(),
      );
    } finally {
      this.driveLoopActive = false;
      this.autoActingHuman = false;
      this.thinkingSeat = null;
      this.hidePendingHumanDraw = false;
    }
    if (this.driveLoopRestartNeeded && this.game && !this.pausedForMemo) {
      const nextToken = this.matchToken;
      this.driveLoopRestartNeeded = false;
      void this.driveGameLoop(nextToken);
    }
  }

  private async driveGameLoopInner(token: number): Promise<void> {
    while (token === this.matchToken && this.game) {
      const g = this.game;

      if (g.phase === 'round_end' || g.phase === 'match_end') {
        logLiveDiag(
          'info',
          'match',
          g.phase,
          g.lastSettlement ? `${g.lastSettlement.kind}:${g.lastSettlement.reason || 'ok'}` : undefined,
          this.diagSnap(),
        );
        this.thinkingSeat = null;
        this.currentCoachEval = null;
        this.tedashiGap = null;
        const roundKey = `${g.roundNo}:${g.honba}`;
        const eventsSnap = g.roundEvents.slice();
        const isMatchEnd = g.phase === 'match_end';
        // Run the Hora / Ryukyoku visual reveal FIRST so heavy Miai end_kyoku workers
        // and synchronous bit-packing never steal frames or swallow the winning-tile reveal!
        let finishP: Promise<void> | null = null;
        const deferredBg = window.setTimeout(() => {
          finishP = this.aiPool.finishRound(roundKey, eventsSnap);
          void this.persistCurrentMatchHistory(isMatchEnd);
          if (isMatchEnd) {
            this.savedCheckpoint = null;
            void clearLiveMatchCheckpoint().catch(() => {});
          } else {
            this.persistActiveCheckpoint();
          }
        }, 120);
        await this.runRoundEndRevealSequence(token);
        window.clearTimeout(deferredBg);
        if (!finishP) {
          finishP = this.aiPool.finishRound(roundKey, eventsSnap);
          void this.persistCurrentMatchHistory(isMatchEnd);
          if (isMatchEnd) {
            this.savedCheckpoint = null;
            void clearLiveMatchCheckpoint().catch(() => {});
          } else {
            this.persistActiveCheckpoint();
          }
        }
        await finishP;
        return;
      }

      if (g.phase === 'own_turn') {
        const actor = g.currentActor;
        const legal = g.getLegalActions(actor);
        if (!legal.length) {
          logLiveDiag('error', 'loop', 'empty_legal', `actor=${actor}`, this.diagSnap());
          return;
        }

        if (actor === this.humanSeat) {
          this.thinkingSeat = null;
          if (this.autoWin) {
            const tsumo = legal.find((a) => a.kind === 'tsumo');
            if (tsumo) {
              g.applyOwnAction(actor, tsumo);
              this.render();
              continue;
            }
          }
          if (this.autoKita && g.mode === '3p') {
            const kitaAct = legal.find((a) => a.kind === 'kita');
            if (kitaAct) {
              g.applyOwnAction(actor, kitaAct);
              this.table3dMeldSlams.set(actor, { kind: 'kita', startedAt: performance.now(), durationMs: 280 });
              this.render();
              continue;
            }
          }
          if (g.riichi[actor] && legal.length === 1) {
            this.autoActingHuman = true;
            try {
              this.render();
              const delay = this.aiPace === 'instant' ? 15 : this.aiPace === 'fast' ? 50 : 100;
              await this.sleep(delay);
              if (token !== this.matchToken) return;
              g.applyOwnAction(actor, legal[0]);
              this.render();
            } finally {
              this.autoActingHuman = false;
            }
            continue;
          }
          // Auto-tsumogiri if user enabled '자동 버림' (never skips tsumo!)
          if (this.autoDiscard && !legal.some((a) => a.kind === 'tsumo')) {
            const drawnT = g.afterCall ? null : g.drawnTile[actor];
            const autoAct =
              (drawnT ? legal.find((a) => a.kind === 'discard' && a.tile === drawnT) : undefined) ??
              legal.find((a) => a.kind === 'discard');
            if (autoAct) {
              this.autoActingHuman = true;
              try {
                this.render();
                const delay = this.aiPace === 'instant' ? 15 : this.aiPace === 'fast' ? 50 : 100;
                await this.sleep(delay);
                if (token !== this.matchToken) return;
                g.applyOwnAction(actor, { ...autoAct, tsumogiri: Boolean(drawnT && autoAct.tile === drawnT) });
                this.render();
              } finally {
                this.autoActingHuman = false;
              }
              continue;
            }
          }
          this.currentCoachEval = null;
          this.render();
          const isPostRiichiTsumo = g.riichi[actor] && legal.some((a) => a.kind === 'tsumo');
          if (legal.length > 1 && (!isPostRiichiTsumo || this.liveCoachMode === 'always' || this.showDangerBar)) {
            void this.refreshHumanCoach(token);
          }
          return;
        }

        // AI turn (avoid redundant full innerHTML rebuild just to flip thinkingSeat)
        this.thinkingSeat = actor;
        this.syncThinkingUi();
        const t0 = performance.now();
        const { chosen, topCandidates } = await this.aiPool.chooseAction(
          actor,
          `${g.roundNo}:${g.honba}`,
          g.roundEvents,
          legal,
        );
        if (token !== this.matchToken) return;
        const isAfterCall = g.afterCall;
        const minWait =
          this.aiPace === 'instant'
            ? 0
            : this.aiPace === 'fast'
              ? isAfterCall
                ? 180
                : 70
              : this.aiPace === 'normal'
                ? isAfterCall
                  ? 560
                  : 300
                : this.aiPace === 'slow'
                  ? isAfterCall
                    ? 1020
                    : 780
                  : computeNaturalAiDelayMs(chosen, topCandidates, g.riichi[actor], false, isAfterCall);
        const elapsed = performance.now() - t0;
        if (elapsed < minWait) await this.sleep(minWait - elapsed);
        if (token !== this.matchToken) return;
        const oppCountBefore = g.hands[actor]?.length || 0;
        const oppDrawnBefore = g.afterCall ? null : g.drawnTile[actor];
        const isDiscardAct = chosen.kind === 'discard' || chosen.kind === 'riichi';
        const isSelfSpecialExtract = chosen.kind === 'kita' || chosen.kind === 'kakan' || chosen.kind === 'ankan';
        // Check whether Kita / Kakan / Ankan extracts from INSIDE the concealed hand vs OUTSIDE (drawn tile)!
        const specialFromInside =
          isSelfSpecialExtract &&
          oppCountBefore >= 2 &&
          (chosen.kind === 'ankan' ||
            (chosen.kind === 'kita' && oppDrawnBefore !== 'N') ||
            (chosen.kind === 'kakan' && Boolean(chosen.tile && oppDrawnBefore !== chosen.tile)));
        const isOppTedashi =
          (isDiscardAct && !chosen.tsumogiri && !isAfterCall && oppCountBefore >= 2) ||
          specialFromInside;
        const oppGapIdx = isOppTedashi
          ? pickRandomTedashiGapIndex(oppCountBefore)
          : Math.max(0, oppCountBefore - 1);
        const oppFromEl = isDiscardAct
          ? this.container?.querySelector<HTMLElement>(
              `[data-opp-seat="${actor}"][data-opp-idx="${oppGapIdx}"]`,
            )
          : null;
        const oppFromRect = oppFromEl ? oppFromEl.getBoundingClientRect() : null;
        const oppSeatDeg = this.seatDegFor(actor);

        g.applyOwnAction(actor, chosen);
        this.thinkingSeat = null;
        logLiveDiag(
          'info',
          'turn',
          'ai_act',
          `s=${actor} ${chosen.kind}:${chosen.actionStr}`,
          this.diagSnap(),
        );

        const flightMs = this.getFlightDurationMs();
        const gapMs = this.getGapPauseMs();
        if (isDiscardAct && chosen.tile && (oppFromRect || this.tilt3d) && flightMs > 0) {
          this.pendingFlight = {
            seat: actor,
            tile: chosen.tile,
            isRiichi: chosen.kind === 'riichi',
            seatDeg: oppSeatDeg,
            fromRect: oppFromRect
              ? {
                  left: oppFromRect.left,
                  top: oppFromRect.top,
                  width: oppFromRect.width,
                  height: oppFromRect.height,
                }
              : { left: 0, top: 0, width: 32, height: 42 },
            durationMs: flightMs,
          };
        }
        if (chosen.kind === 'riichi') {
          const deg = oppSeatDeg;
          const seatDir: Table3DSeatState['dir'] =
            deg === 0 ? 'bottom' : deg === -90 ? 'right' : deg === 180 ? 'top' : 'left';
          const nowT = performance.now();
          this.riichiTossSeat = actor;
          this.riichiTossAt = nowT;
          this.table3dRiichiStick = { seatDir, startedAt: nowT, durationMs: 300 };
        }
        if (chosen.kind === 'kita' || chosen.kind === 'kakan' || chosen.kind === 'ankan') {
          let meldIdx: number | undefined;
          if (chosen.kind === 'kakan' && chosen.tile) {
            const tk = tileKind(chosen.tile);
            const idx = (g.melds[actor] || []).findIndex(
              (m) => m.type === 'kakan' && tileKind(m.addedTile || m.tiles[0] || '') === tk,
            );
            if (idx >= 0) meldIdx = idx;
          }
          this.table3dMeldSlams.set(actor, {
            kind: chosen.kind === 'kita' ? 'kita' : chosen.kind === 'kakan' ? 'kakan' : 'meld',
            meldIdx,
            startedAt: performance.now(),
            durationMs: 320,
          });
        }

        const phaseAfter: string = g.phase;
        const willBeFreshHumanDraw =
          phaseAfter === 'own_turn' &&
          g.currentActor === this.humanSeat &&
          !g.afterCall &&
          Boolean(g.drawnTile[this.humanSeat]);
        if (isOppTedashi && gapMs > 0 && phaseAfter !== 'round_end' && phaseAfter !== 'match_end') {
          // Keep the newly drawn human tile hidden during the opponent's tedashi animation
          // so it NEVER appears prematurely, vanishes in revealPendingHumanDrawIfNeeded, and blinks back!
          if (willBeFreshHumanDraw) this.hidePendingHumanDraw = true;
          this.tedashiGap = {
            seat: actor,
            gapIdx: oppGapIdx,
            oppCountBefore,
          };
          this.render();
          await this.sleep(gapMs);
          if (token !== this.matchToken) {
            this.hidePendingHumanDraw = false;
            return;
          }
          if (this.visualMode === 'motion') {
            if (this.tilt3d) {
              this.table3dSlides.set(actor, {
                gapIdx: oppGapIdx,
                totalBefore: oppCountBefore,
                startedAt: performance.now(),
                durationMs: 240,
              });
            } else {
              this.pendingFlipScope = {
                kind: 'opp',
                seat: actor,
                beforeRects: this.captureOppHandRects(actor),
                durationMs: 220,
              };
            }
          }
          this.tedashiGap = null;
          if (willBeFreshHumanDraw) {
            this.hidePendingHumanDraw = false;
            continue;
          }
          this.render();
        }

        if (await this.revealPendingHumanDrawIfNeeded(token)) {
          continue;
        }
        if (token !== this.matchToken) return;
        if (!isOppTedashi || gapMs <= 0) {
          if (phaseAfter !== 'round_end' && phaseAfter !== 'match_end') {
            this.render();
            // Visual-first beat: let the opponent's 3D discard flight finish smoothly at 60fps
            // before the next AI starts heavy inference (especially Miai on mobile).
            if (isDiscardAct && flightMs > 0) {
              await this.sleep(Math.min(flightMs, 150));
              if (token !== this.matchToken) return;
            }
          }
        }
        continue;
      }

      if (g.phase === 'reaction') {
        const pendingAi = g.pendingReactionSeats.filter(
          (s) => s !== this.humanSeat && !g.reactionChoices.has(s),
        );
        for (const s of pendingAi) {
          const legal = g.getLegalActions(s);
          if (!legal.length) {
            // Defensive pass so reaction phase can never deadlock if a pending seat has no actions
            logLiveDiag('warn', 'loop', 'react_empty_legal', `s=${s}`, this.diagSnap());
            g.submitReaction(s, { kind: 'pass', actionStr: 'skip' });
            continue;
          }
          this.thinkingSeat = s;
          this.syncThinkingUi();
          const t0 = performance.now();
          const { chosen, topCandidates } = await this.aiPool.chooseAction(
            s,
            `${g.roundNo}:${g.honba}`,
            g.roundEvents,
            legal,
          );
          if (token !== this.matchToken) return;
          const reactMs = Math.round(performance.now() - t0);
          if (chosen.kind !== 'pass' || reactMs > 1000) {
            logLiveDiag(
              reactMs > 2000 ? 'warn' : 'info',
              'turn',
              'ai_react',
              `s=${s} ${chosen.kind}:${chosen.actionStr} ${reactMs}ms`,
              this.diagSnap(),
            );
          }
          if (this.aiPace === 'natural' || this.aiPace === 'slow') {
            const waitMs =
              this.aiPace === 'slow'
                ? chosen.kind === 'pass'
                  ? 220
                  : 440
                : computeNaturalAiDelayMs(chosen, topCandidates, g.riichi[s], true);
            const elapsed = performance.now() - t0;
            if (elapsed < waitMs) await this.sleep(waitMs - elapsed);
            if (token !== this.matchToken) return;
          }
          if (chosen.kind === 'chi' || chosen.kind === 'pon' || chosen.kind === 'daiminkan') {
            this.table3dMeldSlams.set(s, { kind: 'meld', startedAt: performance.now(), durationMs: 320 });
          }
          g.submitReaction(s, chosen);
        }
        this.thinkingSeat = null;

        if (g.phase !== 'reaction') {
          if (g.phase === 'round_end' || g.phase === 'match_end') {
            // Jump straight into runRoundEndRevealSequence without a blank pre-reveal frame!
            continue;
          }
          if (await this.revealPendingHumanDrawIfNeeded(token)) {
            continue;
          }
          if (token !== this.matchToken) return;
          this.render();
          // Give player a crisp visual beat to register an AI Chi/Pon/Kan call shout + 320ms meld slam
          // before the follow-up discard starts!
          if (g.phase === 'own_turn' && g.afterCall && g.currentActor !== this.humanSeat) {
            const postCallBeat = this.getPostCallBeatMs();
            if (postCallBeat > 0) {
              await this.sleep(postCallBeat);
              if (token !== this.matchToken) return;
            }
          }
          continue;
        }

        const hLegal = g.getLegalActions(this.humanSeat);
        if (hLegal.length > 0) {
          if (this.autoWin) {
            const ron = hLegal.find((a) => a.kind === 'ron');
            if (ron) {
              g.submitReaction(this.humanSeat, ron);
              this.render();
              continue;
            }
          }
          if (this.noCall && !hLegal.some((a) => a.kind === 'ron')) {
            const pass = hLegal.find((a) => a.kind === 'pass');
            if (pass) {
              g.submitReaction(this.humanSeat, pass);
              if (await this.revealPendingHumanDrawIfNeeded(token)) {
                continue;
              }
              if (token !== this.matchToken) return;
              this.render();
              continue;
            }
          }
          this.currentCoachEval = null;
          const promptKey = `${g.roundNo}:${g.honba}:${g.roundEvents.length}`;
          if (this.lastCallPromptKey !== promptKey && hLegal.some((a) => a.kind !== 'pass')) {
            this.lastCallPromptKey = promptKey;
            playAudio.playCallPrompt(hLegal.some((a) => a.kind === 'ron'));
          }
          this.render();
          if (hLegal.length > 1 && this.liveCoachMode !== 'off') {
            void this.refreshHumanCoach(token);
          }
          return;
        }
        return;
      }
    }
  }

  private buildCoachFlashParts(
    cf: NonNullable<LivePlayController['coachFlash']>,
  ): { vignetteHtml: string; noteHtml: string } | null {
    if (!this.game || this.liveCoachMode !== 'after') return null;
    const elapsed = performance.now() - cf.startedAt;
    if (elapsed >= cf.durationMs) return null;
    const delayMs = Math.max(0, Math.round(elapsed));
    const g = this.game;
    const h = this.humanSeat;
    const pnum = g.players;
    const vignetteHtml =
      cf.vignetteDurationMs > 0 && elapsed < cf.vignetteDurationMs
        ? `<div class="pr-play-coach-vignette is-${cf.verdict}" id="pr-play-coach-vignette" data-cf-seq="${cf.seq}" style="animation-duration:${cf.vignetteDurationMs}ms;animation-delay:-${delayMs}ms" aria-hidden="true"></div>`
        : '';
    const visCtx: ActionVisualContext = {
      calledTile: cf.calledTile,
      calledFrom: cf.calledFrom,
      ownerSeat: h,
      players: pnum,
      existingMelds: g.melds[h],
    };
    const fmtPct = (p: number) => {
      const pct = p * 100;
      if (pct <= 0.05) return '0%';
      if (pct < 10) return `${pct.toFixed(1)}%`;
      return `${Math.round(pct)}%`;
    };
    const renderOrbCoreHtml = (act: string): string => {
      const s = String(act || '').trim();
      const low = s.toLowerCase();
      if (!s) return '<span class="pr-cn-act-lbl">-</span>';
      if (low === 'skip' || low === 'pass' || low === 'none') {
        return '<span class="pr-cn-act-lbl">패스</span>';
      }
      if (low === 'tsumo') return '<span class="pr-cn-act-lbl is-win">쯔모</span>';
      if (low === 'ron') return '<span class="pr-cn-act-lbl is-win">론</span>';
      if (low === 'kita' || low === 'nukidora') return '<span class="pr-cn-act-lbl">북빼기</span>';
      if (low === 'kyushu') return '<span class="pr-cn-act-lbl">유국</span>';
      if (low === 'riichi' || low === 'reach') return '<span class="pr-cn-act-lbl is-riichi">리치</span>';
      const firstTile = (raw: string) =>
        raw.match(/(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])/)?.[0] || '';
      if (low.startsWith('riichi:') || low.startsWith('reach:')) {
        const t = firstTile(s.slice(s.indexOf(':') + 1));
        return `<span class="pr-cn-act-call is-riichi"><b>리치</b>${t ? renderViewerTile(t, 'sm') : ''}</span>`;
      }
      if (low === 'chi' || low.startsWith('chi')) {
        const t = visCtx.calledTile || firstTile(s.slice(s.indexOf(':') + 1));
        return `<span class="pr-cn-act-call"><b>치</b>${t ? renderViewerTile(t, 'sm') : ''}</span>`;
      }
      if (low === 'pon' || low.startsWith('pon')) {
        const t = visCtx.calledTile || firstTile(s.slice(s.indexOf(':') + 1));
        return `<span class="pr-cn-act-call"><b>퐁</b>${t ? renderViewerTile(t, 'sm') : ''}</span>`;
      }
      if (
        low === 'kan' ||
        low === 'daiminkan' ||
        low.startsWith('kan:') ||
        low.startsWith('daiminkan:') ||
        low.startsWith('ankan:') ||
        low.startsWith('kakan:')
      ) {
        const t = visCtx.calledTile || firstTile(s.slice(s.indexOf(':') + 1));
        return `<span class="pr-cn-act-call"><b>깡</b>${t ? renderViewerTile(t, 'sm') : ''}</span>`;
      }
      if (/^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(s)) {
        return renderViewerTile(s, 'sm');
      }
      return renderActionVisualHtml(s, visCtx);
    };
    const renderConcentricOrb = (
      act: string,
      prob: number,
      cls: string,
      opts: { capPrefix?: string; withRipples?: boolean; comboBadge?: string },
    ) => {
      const clamped = Math.max(0.02, Math.min(1, prob));
      const circ = 150.8; // 2 * PI * 24
      const dash = (clamped * circ).toFixed(1);
      const ripples = opts.withRipples
        ? `<span class="pr-cn-ripple" style="animation-delay:-${delayMs}ms"></span>`
        : '';
      return `
        <div class="pr-cn-node ${cls}">
          ${opts.comboBadge || ''}
          <div class="pr-cn-orb">
            ${ripples}
            <svg class="pr-cn-svg" viewBox="0 0 56 56" aria-hidden="true">
              <circle class="pr-cn-inner-ring" cx="28" cy="28" r="20"/>
              <circle class="pr-cn-track" cx="28" cy="28" r="24"/>
              <circle class="pr-cn-arc" cx="28" cy="28" r="24" stroke-dasharray="${dash} 152"/>
            </svg>
            <span class="pr-cn-core">${renderOrbCoreHtml(act)}</span>
          </div>
          <span class="pr-cn-cap">
            ${opts.capPrefix ? `<small>${opts.capPrefix}</small>` : ''}
            <em class="pr-cn-pct">${fmtPct(prob)}</em>
          </span>
        </div>
      `;
    };
    const renderAnchoredTileRiser = (
      act: string,
      prob: number,
      anchor: { x: number; y: number; w: number; h: number },
      roleCls: string,
      opts: { prefix?: string; withRipples?: boolean; comboBadge?: string; tagLabel?: string },
    ) => {
      const tileCode = act.replace(/^riichi:/i, '');
      const isTileStr = /^(?:[1-9][mps]|5[mps]r|0[mps]|[ESWNPFC])$/.test(tileCode);
      const innerTile = isTileStr
        ? renderViewerTile(tileCode, 'hd', '', '', undefined, this.tilt3d)
        : `<span class="pr-cn-core">${renderActionVisualHtml(act, visCtx)}</span>`;
      const ripples = opts.withRipples
        ? `<span class="pr-cn-ripple" style="animation-delay:-${delayMs}ms"></span>`
        : '';
      const clamped = Math.max(0.03, Math.min(1, prob));
      const barPct = Math.round(clamped * 100);
      return `
        <div class="pr-cn-tile-riser ${roleCls}" style="left:${anchor.x.toFixed(1)}px;top:${anchor.y.toFixed(1)}px;--cn-tw:${anchor.w.toFixed(1)}px;--cn-th:${anchor.h.toFixed(1)}px;animation-duration:${cf.durationMs}ms;animation-delay:-${delayMs}ms">
          <div class="pr-cn-tile-hud">
            ${opts.comboBadge || ''}
            ${opts.tagLabel ? `<span class="pr-cn-tag is-${cf.verdict}">${opts.tagLabel}</span>` : ''}
            <span class="pr-cn-cap">
              ${opts.prefix ? `<small>${opts.prefix}</small>` : ''}
              <em class="pr-cn-pct">${fmtPct(prob)}</em>
            </span>
          </div>
          <div class="pr-cn-tile-shell">
            ${ripples}
            <div class="pr-cn-tile-face">${innerTile}</div>
            <span class="pr-cn-tile-tint" aria-hidden="true"></span>
            <span class="pr-cn-tile-bar" aria-hidden="true"><i style="width:${barPct}%"></i></span>
          </div>
        </div>
      `;
    };

    const comboCls = cf.combo >= 5 ? ' is-fever' : cf.combo >= 3 ? ' is-hot' : '';
    const comboBadge =
      cf.verdict === 'match' && cf.combo >= 2
        ? `<span class="pr-cn-combo${comboCls}">${cf.combo} COMBO</span>`
        : '';

    // Anchored in-place tile rising mode: chosen tile & AI best tile rise directly from their exact hand slots!
    if (cf.verdict === 'match' && cf.actualAnchor) {
      const riserHtml = renderAnchoredTileRiser(cf.actual, cf.actualProb, cf.actualAnchor, 'is-match', {
        prefix: '일치',
        withRipples: true,
        comboBadge,
      });
      const noteHtml = `<div class="pr-play-coach-note-layer is-${cf.verdict}" id="pr-play-coach-note" data-cf-seq="${cf.seq}" aria-hidden="true">${riserHtml}</div>`;
      return { vignetteHtml, noteHtml };
    }
    if (cf.verdict !== 'match' && cf.actualAnchor && cf.bestAnchor) {
      const wrongHtml = renderAnchoredTileRiser(
        cf.actual,
        cf.actualProb,
        cf.actualAnchor,
        `is-wrong is-${cf.verdict}`,
        {
          withRipples: false,
          tagLabel: cf.verdict === 'blunder' ? '악수' : '불일치',
        },
      );
      const bestHtml = renderAnchoredTileRiser(cf.best, cf.bestProb, cf.bestAnchor, 'is-best', {
        prefix: 'AI',
        withRipples: true,
      });
      const noteHtml = `<div class="pr-play-coach-note-layer is-${cf.verdict}" id="pr-play-coach-note" data-cf-seq="${cf.seq}" aria-hidden="true">${wrongHtml}${bestHtml}</div>`;
      return { vignetteHtml, noteHtml };
    }

    const noteBody =
      cf.verdict === 'match'
        ? renderConcentricOrb(cf.actual, cf.actualProb, 'is-match', {
            capPrefix: '일치',
            withRipples: true,
            comboBadge,
          })
        : `${renderConcentricOrb(cf.actual, cf.actualProb, `is-wrong is-${cf.verdict}`, {
            withRipples: false,
          })}<div class="pr-cn-bridge"><span class="pr-cn-tag is-${cf.verdict}">${cf.verdict === 'blunder' ? '악수' : '불일치'}</span><span class="pr-cn-arr">›</span></div>${renderConcentricOrb(cf.best, cf.bestProb, 'is-best', {
            capPrefix: 'AI',
            withRipples: true,
          })}`;
    const noteHtml = `<div class="pr-play-coach-note is-${cf.verdict}" id="pr-play-coach-note" data-cf-seq="${cf.seq}" style="animation-duration:${cf.durationMs}ms;animation-delay:-${delayMs}ms" aria-hidden="true">${noteBody}</div>`;
    return { vignetteHtml, noteHtml };
  }

  private mountCoachFlashToDom(): void {
    if (!this.container || !this.coachFlash || typeof document === 'undefined') return;
    const stage = this.container.querySelector<HTMLElement>('.pr-play-stage');
    if (!stage) return;
    const parts = this.buildCoachFlashParts(this.coachFlash);
    if (!parts) return;
    const sr = stage.getBoundingClientRect();
    if (sr.width <= 0 || sr.height <= 0) return;

    // Mount into a detached fixed portal on document.body so subsequent this.render() calls
    // NEVER detach, re-layout, or restart the GPU-composited rising tiles & edge glow!
    document.getElementById('pr-play-coach-portal')?.remove();
    const portal = document.createElement('div');
    portal.id = 'pr-play-coach-portal';
    portal.className = `pr-play-coach-portal${this.tilt3d ? ' is-tilt-3d' : ''}`;
    portal.setAttribute('aria-hidden', 'true');
    const handBottom = stage.style.getPropertyValue('--pr-3d-hand-bottom-px');
    const handH = stage.style.getPropertyValue('--pr-3d-hand-h-px');
    portal.style.left = `${sr.left.toFixed(1)}px`;
    portal.style.top = `${sr.top.toFixed(1)}px`;
    portal.style.width = `${sr.width.toFixed(1)}px`;
    portal.style.height = `${sr.height.toFixed(1)}px`;
    if (handBottom) portal.style.setProperty('--pr-3d-hand-bottom-px', handBottom);
    if (handH) portal.style.setProperty('--pr-3d-hand-h-px', handH);
    portal.innerHTML = `${parts.vignetteHtml}${parts.noteHtml}`;
    document.body.appendChild(portal);
  }

  private applyCoachFeedbackResult(
    action: LiveLegalAction,
    evalRes: HumanCoachEval,
    meta: {
      turnLabel: string;
      calledTile?: string;
      calledFrom?: number;
      handTileRects?: Array<{ tile: string; x: number; y: number; w: number; h: number }>;
      actualHandIdx?: number;
    },
    modeAtAction: LiveCoachMode,
    mountDirectly: boolean,
  ): void {
    const cands = evalRes.candidates;
    if (!cands || cands.length < 2) return;
    const best = cands[0];
    const actStr = action.actionStr;
    const isPassCand = (s: string) => s === 'skip' || s === 'pass' || s === 'none';
    const matchesAction = (candAct: string, exactOnly = false): boolean => {
      const ca = String(candAct || '').trim();
      const cal = ca.toLowerCase();
      if (ca === actStr) return true;
      if (action.kind === 'pass') return isPassCand(cal);
      if (action.kind === 'riichi') {
        if (cal === 'riichi' || cal === 'reach') return !exactOnly;
        if (cal.startsWith('riichi:') || cal.startsWith('reach:')) {
          const ct = ca.slice(ca.indexOf(':') + 1);
          return !exactOnly || (Boolean(action.tile) && tileKind(ct) === tileKind(action.tile!));
        }
        return false;
      }
      if (action.kind === 'chi') {
        return !exactOnly && (cal === 'chi' || cal.startsWith('chi:') || cal.startsWith('chi_'));
      }
      if (action.kind === 'pon') {
        return !exactOnly && (cal === 'pon' || cal.startsWith('pon:'));
      }
      if (action.kind === 'daiminkan') {
        return !exactOnly && (cal === 'kan' || cal === 'daiminkan' || cal.startsWith('kan:') || cal.startsWith('daiminkan:'));
      }
      if (action.kind === 'ankan') {
        return !exactOnly && (cal === 'ankan' || cal.startsWith('ankan:'));
      }
      if (action.kind === 'kakan') {
        return !exactOnly && (cal === 'kakan' || cal.startsWith('kakan:'));
      }
      if (action.kind === 'kita') return cal === 'kita' || cal === 'nukidora';
      if (action.kind === 'ron') return cal === 'ron' || cal === 'hora';
      if (action.kind === 'tsumo') return cal === 'tsumo' || cal === 'hora';
      if (action.kind === 'discard' && action.tile && !ca.includes(':')) {
        return tileKind(ca) === tileKind(action.tile) && (!exactOnly || isRedTile(ca) === isRedTile(action.tile));
      }
      return false;
    };
    const matchCand =
      cands.find((c) => c.action === actStr) ||
      cands.find((c) => matchesAction(c.action, true)) ||
      cands.find((c) => matchesAction(c.action, false));
    const actualProb = matchCand ? matchCand.prob : 0;
    const isMatch = matchesAction(best.action, true) || (matchCand === best);
    const thresh = this.blunderThresholdPct / 100;
    const verdict: 'match' | 'inacc' | 'blunder' = isMatch
      ? 'match'
      : actualProb < thresh
        ? 'blunder'
        : 'inacc';

    this.coachJudged++;
    if (verdict === 'match') {
      this.coachMatches++;
      this.coachCombo++;
    } else {
      this.coachCombo = 0;
    }
    if (verdict === 'blunder') this.coachBlunders++;
    this.lastCoachFeedback = {
      turnLabel: meta.turnLabel,
      actual: actStr,
      actualProb,
      best: best.action,
      bestProb: best.prob,
      verdict,
      topCandidates: cands.slice(0, 6),
      tenpai: evalRes.tenpai,
      valueProbs: evalRes.valueProbs,
      calledTile: meta.calledTile,
      calledFrom: meta.calledFrom,
    };

    // Concentric judgement emblem + peripheral edge vignette + AI coach SFX:
    // Applies ONLY in 'after' (버린 직후) mode so 'always' mode stays calm.
    this.clearCoachFlash();
    if (modeAtAction !== 'after' || this.liveCoachMode !== 'after') return;
    const seq = ++this.coachFlashSeq;
    const durationMs = verdict === 'match' ? 780 : verdict === 'blunder' ? 1200 : 1050;
    const vignetteDurationMs = verdict === 'blunder' ? 980 : verdict === 'inacc' ? 850 : 0;
    const rects = meta.handTileRects || [];
    const findAnchor = (
      act: string,
      preferredIdx?: number,
      avoidIdx?: number,
    ): { anchor: { x: number; y: number; w: number; h: number } | null; idx: number } => {
      if (!rects.length) return { anchor: null, idx: -1 };
      const t = act.replace(/^riichi:/i, '');
      const k = tileKind(t);
      if (k < 0) return { anchor: null, idx: -1 };
      if (
        typeof preferredIdx === 'number' &&
        preferredIdx >= 0 &&
        preferredIdx < rects.length &&
        tileKind(rects[preferredIdx].tile) === k
      ) {
        const r = rects[preferredIdx];
        return { anchor: { x: r.x, y: r.y, w: r.w, h: r.h }, idx: preferredIdx };
      }
      let exactIdx = -1;
      let kindIdx = -1;
      for (let i = 0; i < rects.length; i++) {
        if (i === avoidIdx) continue;
        if (rects[i].tile === t) {
          exactIdx = i;
          break;
        }
        if (kindIdx < 0 && tileKind(rects[i].tile) === k) {
          kindIdx = i;
        }
      }
      const pick = exactIdx >= 0 ? exactIdx : kindIdx;
      if (pick >= 0) {
        const r = rects[pick];
        return { anchor: { x: r.x, y: r.y, w: r.w, h: r.h }, idx: pick };
      }
      return { anchor: null, idx: -1 };
    };
    const actFound = findAnchor(actStr, meta.actualHandIdx);
    const bestFound = verdict === 'match' ? actFound : findAnchor(best.action, undefined, actFound.idx);
    this.coachFlash = {
      seq,
      verdict,
      actual: actStr,
      actualProb,
      best: best.action,
      bestProb: best.prob,
      combo: this.coachCombo,
      actualAnchor: actFound.anchor,
      bestAnchor: bestFound.anchor,
      calledTile: meta.calledTile,
      calledFrom: meta.calledFrom,
      startedAt: performance.now(),
      durationMs,
      vignetteDurationMs,
    };
    if (verdict === 'match') {
      playAudio.playCoachMatch(this.coachCombo);
    } else if (verdict === 'blunder') {
      playAudio.playCoachBlunder();
    }
    // Mount immediately on frame 0 so rising tiles & concentric rings launch the instant you discard/call!
    if (mountDirectly || this.container?.querySelector('.pr-play-stage')) {
      this.mountCoachFlashToDom();
    }
    this.coachFlashTimer = window.setTimeout(() => {
      if (this.coachFlash?.seq === seq) {
        this.coachFlash = null;
        this.coachFlashTimer = null;
        document.getElementById('pr-play-coach-portal')?.remove();
      }
    }, durationMs + 50);
  }

  private recordCoachFeedbackForAction(
    action: LiveLegalAction,
    handTileRects?: Array<{ tile: string; x: number; y: number; w: number; h: number }>,
    actualHandIdx?: number,
  ): void {
    if (!this.game || this.liveCoachMode === 'off') return;
    const g = this.game;
    const turnNum = (g.rivers[this.humanSeat]?.length || 0) + 1;
    const meta = {
      turnLabel: `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국 ${turnNum}순`,
      calledTile: g.reactionTrigger?.tile,
      calledFrom: g.reactionTrigger?.actor,
      handTileRects,
      actualHandIdx,
    };
    const roundKey = `${g.roundNo}:${g.honba}`;
    const evalKey = `${roundKey}:${g.roundEvents.length}`;
    const modeAtAction = this.liveCoachMode;

    if (
      this.currentCoachEval &&
      this.currentCoachEvalKey === evalKey &&
      this.currentCoachEval.candidates.length >= 2
    ) {
      this.applyCoachFeedbackResult(action, this.currentCoachEval, meta, modeAtAction, false);
      return;
    }

    // Player discarded fast before refreshHumanCoach resolved: attach to in-flight evaluation
    // (or evaluate pre-action snapshot) so '버린 직후' NEVER drops a turn!
    const token = this.matchToken;
    const preEvents = g.roundEvents.slice();
    const pendingMatch =
      this.pendingCoachEval && this.pendingCoachEval.key === evalKey
        ? this.pendingCoachEval.promise
        : null;
    void (async () => {
      if (!this.coachOptActive) {
        const ok = await this.ensureLiveCoach(token);
        if (!ok || token !== this.matchToken) return;
      }
      const res = pendingMatch
        ? await pendingMatch
        : await this.aiPool.evaluateHumanTurn(roundKey, preEvents, false);
      if (token !== this.matchToken || !res || res.candidates.length < 2) return;
      this.applyCoachFeedbackResult(action, res, meta, modeAtAction, true);
    })();
  }

  private async handleHumanAction(
    action: LiveLegalAction,
    srcHandIdx?: number,
    overrideFromRect?: FlightBoxRect,
  ): Promise<void> {
    if (!this.game || this.pausedForMemo || this.humanActionBusy || this.autoActingHuman) {
      if (this.game) {
        const why = this.pausedForMemo
          ? 'pausedForMemo'
          : this.humanActionBusy
            ? 'humanActionBusy'
            : 'autoActingHuman';
        logLiveDiag('warn', 'human', 'human_blocked', `${why} act=${action.actionStr}`, this.diagSnap());
      }
      return;
    }
    // Double-check strict riichi lock: when in riichi, only tsumogiri of the drawn tile is allowed for discards.
    if (
      this.game.phase === 'own_turn' &&
      this.game.currentActor === this.humanSeat &&
      this.game.riichi[this.humanSeat] &&
      action.kind === 'discard'
    ) {
      const curDrawn = this.game.afterCall ? null : this.game.drawnTile[this.humanSeat];
      if (!curDrawn || action.tile !== curDrawn || action.tsumogiri !== true) {
        logLiveDiag(
          'warn',
          'human',
          'human_blocked',
          `riichi_lock act=${action.actionStr} drawn=${curDrawn || 'none'}`,
          this.diagSnap(),
        );
        return;
      }
    }
    this.humanActionBusy = true;
    const token = this.matchToken;
    let shouldDriveAfter = false;
    try {
    const isDiscardAct =
      this.game.phase === 'own_turn' &&
      this.game.currentActor === this.humanSeat &&
      (action.kind === 'discard' || action.kind === 'riichi');
    const isHumanSpecialExtract =
      this.game.phase === 'own_turn' &&
      this.game.currentActor === this.humanSeat &&
      (action.kind === 'kita' || action.kind === 'kakan' || action.kind === 'ankan');
    let humanFromRect: FlightBoxRect | null = null;
    let isHumanTedashi = false;
    let selfGapIdx = -1;
    let selfDisplayTilesBefore: Array<string | null> | undefined;
    let selfDrawnIdxBefore = -1;
    let coachHandTileRects: Array<{ tile: string; x: number; y: number; w: number; h: number }> | undefined;

    if ((isDiscardAct || isHumanSpecialExtract) && this.container) {
      const handBtns = Array.from(
        this.container.querySelectorAll<HTMLElement>('[data-play-hand-tile]'),
      );
      let stageRectForCoach: DOMRect | null = null;
      if (this.liveCoachMode === 'after' && isDiscardAct) {
        const stageEl = this.container.querySelector<HTMLElement>('.pr-play-stage');
        if (stageEl && handBtns.length > 0) {
          stageRectForCoach = stageEl.getBoundingClientRect();
          coachHandTileRects = handBtns.map((b) => {
            const br = b.getBoundingClientRect();
            return {
              tile: b.dataset.playHandTile || '',
              x: br.left - stageRectForCoach!.left + br.width / 2,
              y: br.top - stageRectForCoach!.top + br.height / 2,
              w: br.width,
              h: br.height,
            };
          });
        }
      }
      const displayBefore = handBtns.map((b) => b.dataset.playHandTile || '');
      selfDrawnIdxBefore = handBtns.findIndex((b) => b.dataset.playIsDrawn === '1');
      const targetTile =
        action.kind === 'kita'
          ? 'N'
          : action.tile || '';

      if (isDiscardAct && action.tile) {
        if (typeof srcHandIdx === 'number' && srcHandIdx >= 0 && srcHandIdx < handBtns.length) {
          selfGapIdx = srcHandIdx;
        } else if (action.tsumogiri && selfDrawnIdxBefore >= 0) {
          selfGapIdx = selfDrawnIdxBefore;
        } else {
          selfGapIdx = displayBefore.indexOf(action.tile);
        }
        const srcEl = selfGapIdx >= 0 ? handBtns[selfGapIdx] : null;
        if (overrideFromRect && overrideFromRect.width > 0) {
          humanFromRect = overrideFromRect;
        } else if (stageRectForCoach && coachHandTileRects && selfGapIdx >= 0 && coachHandTileRects[selfGapIdx]) {
          const cr = coachHandTileRects[selfGapIdx];
          humanFromRect = {
            left: stageRectForCoach.left + cr.x - cr.w / 2,
            top: stageRectForCoach.top + cr.y - cr.h / 2,
            width: cr.w,
            height: cr.h,
          };
        } else if (srcEl) {
          const r = srcEl.getBoundingClientRect();
          humanFromRect = { left: r.left, top: r.top, width: r.width, height: r.height };
        }
        isHumanTedashi =
          !action.tsumogiri &&
          selfDrawnIdxBefore >= 0 &&
          selfGapIdx >= 0 &&
          selfGapIdx !== selfDrawnIdxBefore &&
          displayBefore.length >= 2;
        if (isHumanTedashi) {
          selfDisplayTilesBefore = displayBefore.map((t, i) => (i === selfGapIdx ? null : t));
        }
      } else if (isHumanSpecialExtract && targetTile && displayBefore.length >= 2) {
        // Kita / Kakan / Ankan: distinguish inside concealed hand vs outside drawn tile!
        const drawnTileBefore = selfDrawnIdxBefore >= 0 ? displayBefore[selfDrawnIdxBefore] : '';
        if (action.kind === 'ankan') {
          const kTarget = tileKind(targetTile);
          const removedIdxs = new Set<number>();
          displayBefore.forEach((t, i) => {
            if (tileKind(t) === kTarget) removedIdxs.add(i);
          });
          if (removedIdxs.size > 0) {
            isHumanTedashi = true;
            selfGapIdx = Math.min(...removedIdxs);
            selfDisplayTilesBefore = displayBefore.map((t, i) => (removedIdxs.has(i) ? null : t));
          }
        } else if (drawnTileBefore !== targetTile) {
          // Extracted from INSIDE the concealed hand (not the outside drawn tile!)
          const innerIdx = displayBefore.findIndex((t, i) => i !== selfDrawnIdxBefore && t === targetTile);
          if (innerIdx >= 0) {
            isHumanTedashi = true;
            selfGapIdx = innerIdx;
            selfDisplayTilesBefore = displayBefore.map((t, i) => (i === innerIdx ? null : t));
          }
        }
      }
    }

    this.pushUndoSnapshot();
    this.recordCoachFeedbackForAction(action, coachHandTileRects, selfGapIdx);
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.currentCoachEvalKey = '';
    this.tenpaiHelpOpen = false;

    if (this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
      this.game.applyOwnAction(this.humanSeat, action);
      shouldDriveAfter = true;
      logLiveDiag('info', 'human', 'human_act', `${action.kind}:${action.actionStr}`, this.diagSnap());
    } else if (this.game.phase === 'reaction') {
      if (action.kind === 'pass') {
        playAudio.playCallSkip();
      }
      this.game.submitReaction(this.humanSeat, action);
      shouldDriveAfter = true;
      logLiveDiag('info', 'human', 'human_react', `${action.kind}:${action.actionStr}`, this.diagSnap());
    }
    if (action.kind === 'riichi') {
      const nowT = performance.now();
      this.riichiTossSeat = this.humanSeat;
      this.riichiTossAt = nowT;
      this.table3dRiichiStick = { seatDir: 'bottom', startedAt: nowT, durationMs: 300 };
    }
    if (
      action.kind === 'chi' ||
      action.kind === 'pon' ||
      action.kind === 'daiminkan' ||
      action.kind === 'ankan' ||
      action.kind === 'kakan' ||
      action.kind === 'kita'
    ) {
      let meldIdx: number | undefined;
      if (action.kind === 'kakan' && action.tile) {
        const tk = tileKind(action.tile);
        const idx = (this.game.melds[this.humanSeat] || []).findIndex(
          (m) => m.type === 'kakan' && tileKind(m.addedTile || m.tiles[0] || '') === tk,
        );
        if (idx >= 0) meldIdx = idx;
      }
      this.table3dMeldSlams.set(this.humanSeat, {
        kind: action.kind === 'kita' ? 'kita' : action.kind === 'kakan' ? 'kakan' : 'meld',
        meldIdx,
        startedAt: performance.now(),
        durationMs: 320,
      });
    }
    this.schedulePersistCheckpoint();

    const flightMs = this.getFlightDurationMs();
    const gapMs = this.getGapPauseMs();
    if (isDiscardAct && action.tile && humanFromRect && flightMs > 0) {
      this.pendingFlight = {
        seat: this.humanSeat,
        tile: action.tile,
        isRiichi: action.kind === 'riichi',
        seatDeg: 0,
        fromRect: humanFromRect,
        durationMs: flightMs,
      };
    }

    if (
      isHumanTedashi &&
      selfDisplayTilesBefore &&
      gapMs > 0 &&
      this.game.phase !== 'round_end' &&
      this.game.phase !== 'match_end'
    ) {
      this.tedashiGap = {
        seat: this.humanSeat,
        gapIdx: selfGapIdx,
        selfDisplayTiles: selfDisplayTilesBefore,
        selfDrawnIdx: selfDrawnIdxBefore,
      };
      this.render();
      await this.sleep(gapMs);
      if (token !== this.matchToken) {
        shouldDriveAfter = false;
        return;
      }
      if (this.visualMode === 'motion') {
        this.pendingFlipScope = {
          kind: 'self',
          seat: this.humanSeat,
          beforeRects: this.captureSelfHandRects(),
          durationMs: 220,
        };
      }
      this.tedashiGap = null;
      this.render();
      if (this.visualMode === 'motion') {
        await this.sleep(140);
        if (token !== this.matchToken) {
          shouldDriveAfter = false;
          return;
        }
      }
      shouldDriveAfter = true;
    } else {
      // Avoid double-rendering when human immediately transitions into their own turn (e.g. pass -> draw, kan -> rinshan)
      const immediatelyHumanTurn =
        this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat;
      const resolvedIntoOppCall =
        action.kind === 'pass' &&
        this.game.phase === 'own_turn' &&
        this.game.afterCall &&
        this.game.currentActor !== this.humanSeat;
      if (resolvedIntoOppCall) {
        this.table3dMeldSlams.set(this.game.currentActor, {
          kind: 'meld',
          startedAt: performance.now(),
          durationMs: 320,
        });
      }
      if (!immediatelyHumanTurn && this.game.phase !== 'round_end' && this.game.phase !== 'match_end') {
        this.render();
        if (resolvedIntoOppCall) {
          await this.sleep(this.getPostCallBeatMs());
          if (token !== this.matchToken) {
            shouldDriveAfter = false;
            return;
          }
        } else if (isDiscardAct && flightMs > 0) {
          // Visual-first scheduling: give human discard flight + AI 직후 rising tile burst a clean
          // 60fps runway before opponent AIs start inferring!
          await this.sleep(Math.min(flightMs, 175));
          if (token !== this.matchToken) {
            shouldDriveAfter = false;
            return;
          }
        }
      }
      shouldDriveAfter = true;
    }
    } catch (err) {
      console.error('[playView] handleHumanAction error:', err);
      logLiveDiag(
        'error',
        'human',
        'human_act_err',
        err instanceof Error ? err.message : String(err),
        this.diagSnap(),
      );
    } finally {
      this.humanActionBusy = false;
      this.tedashiGap = null;
    }
    if (shouldDriveAfter && token === this.matchToken) {
      await this.driveGameLoop(token);
    }
  }

  private openCurrentMatchForReview(opts?: { midGame?: boolean; modelVersions?: string[]; autoStart?: boolean }): void {
    if (!this.game) return;
    const isMidGame = Boolean(opts?.midGame && this.game.phase !== 'match_end');
    const hasCompleted = this.game.completedRoundsEvents.length > 0;
    const hasCurrent = this.game.roundEvents.length > 1;
    if (!hasCompleted && !(isMidGame && hasCurrent)) {
      this.cb.showToast('복기할 수순이 아직 없습니다.');
      return;
    }
    const paipu = this.game.toParsedPaipu(isMidGame);
    const seat = this.humanSeat;
    if (isMidGame) {
      this.persistActiveCheckpoint();
      ++this.matchToken;
      this.thinkingSeat = null;
      this.cb.onOpenPaipuForReview(paipu, seat, {
        modelVersions: opts?.modelVersions,
        autoStart: opts?.autoStart,
        midGameReturn: true,
      });
    } else {
      this.destroyMatch();
      this.cb.onOpenPaipuForReview(paipu, seat, {
        modelVersions: opts?.modelVersions,
        autoStart: opts?.autoStart,
        midGameReturn: false,
      });
    }
  }

  private async downloadCurrentMjai(): Promise<void> {
    if (!this.game) {
      this.cb.showToast('저장할 대국 기록이 없습니다.');
      return;
    }
    const includeCurrent = this.game.completedRoundsEvents.length === 0;
    if (includeCurrent && this.game.roundEvents.length <= 1) {
      this.cb.showToast('저장할 국 기록이 아직 없습니다.');
      return;
    }
    const jsonl = this.game.exportMjaiJsonl(includeCurrent);
    const filename = `paipu-live-${this.game.mode}-${Date.now()}.jsonl`;
    const res = await saveTextDownloadFile(filename, jsonl);
    if (res.ok) {
      this.cb.showToast(
        res.via === 'web'
          ? `JSONL 저장 시작: ${filename}`
          : `JSONL 저장 완료: ${res.location || filename}`,
      );
    } else {
      this.cb.showToast(`JSONL 저장 실패: ${res.error || '알 수 없는 오류'}`);
    }
  }

  private openCurrentMatchInRawViewer(): void {
    if (!this.game || !this.cb.onOpenRawPaipuViewer) return;
    const includeCurrent = this.game.completedRoundsEvents.length === 0;
    if (includeCurrent && this.game.roundEvents.length <= 1) {
      this.cb.showToast('볼 수 있는 패보 기록이 아직 없습니다.');
      return;
    }
    const paipu = this.game.toParsedPaipu(includeCurrent);
    this.cb.onOpenRawPaipuViewer(paipu, this.humanSeat);
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  render(): void {
    if (!this.container) return;
    if (this.loadingStatus) {
      this.disconnectBoardScaler();
      const loadPct = Math.max(0, Math.min(100, Math.round(this.loadingProgress)));
      if (!this.tileSvgsPreloaded && typeof Image !== 'undefined') {
      this.tileSvgsPreloaded = true;
      const codes = [
        '1m','2m','3m','4m','5m','0m','6m','7m','8m','9m',
        '1p','2p','3p','4p','5p','0p','6p','7p','8p','9p',
        '1s','2s','3s','4s','5s','0s','6s','7s','8s','9s',
        'E','S','W','N','P','F','C',
      ];
      for (const c of codes) {
        const im = new Image();
        im.src = `/portal/tiles/${c}.svg`;
      }
    }

    const preserved3dCanvas =
      this.tilt3d && this.table3dCanvasEl && this.table3dRenderer ? this.table3dCanvasEl : null;

    this.container.innerHTML = `
        <section class="pr-card pr-play-loading">
          <div class="pr-spinner" aria-hidden="true"></div>
          <h3>AI 대국 테이블 준비 중</h3>
          <div class="pr-play-load-prog">
            <div class="pr-progress-track"><div class="pr-progress-fill" style="width:${loadPct}%"></div></div>
            <div class="pr-play-load-meta">
              <span class="pr-muted">${esc(this.loadingStatus)}</span>
              <strong>${loadPct}%</strong>
            </div>
          </div>
          ${
            this.returnToViewerAfterPlayOn
              ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-play-loading-return" style="margin-top:14px">${this.playOnOrigin === 'editor' ? '← 국면 편집으로 돌아가기' : '← 패보 복기로 돌아가기'}</button>`
              : ''
          }
        </section>
      `;
      document.getElementById('pr-play-loading-return')?.addEventListener('click', () => {
        this.destroyMatch();
        this.returnToViewerAfterPlayOn = false;
        this.cb.onReturnToViewerFromPlayOn?.();
      });
      translateDomTree(this.container, getSavedLang());
      return;
    }
    if (!this.game) {
      this.disconnectBoardScaler();
      this.renderLobby();
    } else {
      this.flushGameAudioEvents();
      this.renderTable();
    }
    translateDomTree(this.container, getSavedLang());
  }

  private flushGameAudioEvents(): void {
    const g = this.game;
    if (!g) return;
    const roundRef = g.roundEvents[0] ?? null;
    if (this.lastAudioRoundRef !== roundRef) {
      this.lastAudioRoundRef = roundRef;
      this.lastAudioEventIdx = 0;
    }
    const evs = g.roundEvents;
    if (this.lastAudioEventIdx >= evs.length) return;
    const fresh = evs.slice(this.lastAudioEventIdx);
    this.lastAudioEventIdx = evs.length;

    let sawReach = false;
    let sawDiscard = false;
    let voiceToPlay: 'riichi' | 'chi' | 'pon' | 'kan' | 'ron' | 'tsumo' | 'kita' | null = null;
    let callSnap = false;

    for (const ev of fresh) {
      const et = ev.type;
      const evActor = Number(ev.actor ?? -1);
      if (et === 'reach') {
        sawReach = true;
        voiceToPlay = 'riichi';
        if (evActor >= 0) this.pushCallShout(evActor, 'riichi', '리치', 920);
      } else if (et === 'dahai') {
        sawDiscard = true;
      } else if (et === 'chi') {
        callSnap = true;
        voiceToPlay = 'chi';
        if (evActor >= 0) this.pushCallShout(evActor, 'chi', '치', 820);
      } else if (et === 'pon') {
        callSnap = true;
        voiceToPlay = 'pon';
        if (evActor >= 0) this.pushCallShout(evActor, 'pon', '퐁', 820);
      } else if (et === 'daiminkan' || et === 'ankan' || et === 'kakan') {
        callSnap = true;
        voiceToPlay = 'kan';
        if (evActor >= 0) this.pushCallShout(evActor, 'kan', '깡', 860);
      } else if (et === 'kita' || et === 'nukidora') {
        callSnap = true;
        voiceToPlay = 'kita';
        if (evActor >= 0) this.pushCallShout(evActor, 'kita', '북빼기', 760);
      } else if (et === 'hora') {
        const isTsumo = Number(ev.actor ?? 0) === Number(ev.target ?? 0);
        voiceToPlay = isTsumo ? 'tsumo' : 'ron';
      }
    }

    if (sawDiscard) {
      playAudio.playTileDiscard(sawReach);
    } else if (callSnap) {
      playAudio.playCallSnap();
    }
    if (voiceToPlay) {
      playAudio.playVoice(voiceToPlay);
    }
  }

  private detachVolPopoverDocListener(): void {
    if (this.volPopoverDocClickHandler && typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', this.volPopoverDocClickHandler, true);
      this.volPopoverDocClickHandler = null;
    }
  }

  private attachVolPopoverDocListener(): void {
    this.detachVolPopoverDocListener();
    if (!this.volPopoverOpen || typeof document === 'undefined') return;
    this.volPopoverDocClickHandler = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('#pr-play-vol-popover') || target.closest('[data-play-vol-pop-btn]')) {
        return;
      }
      this.closeVolPopover();
    };
    document.addEventListener('pointerdown', this.volPopoverDocClickHandler, true);
  }

  private closeVolPopover(): void {
    if (!this.volPopoverOpen) return;
    this.volPopoverOpen = false;
    this.detachVolPopoverDocListener();
    this.render();
  }

  private renderAudioMixerHtml(variant: 'lobby' | 'dock'): string {
    const isLobby = variant === 'lobby';
    const isCompact = !isLobby;
    const ch = playAudio.getChannelPrefs();
    const masterMuted = playAudio.isMasterMuted();
    const masterPct = Math.round(playAudio.getMasterVolume() * 100);
    const masterOff = masterMuted || masterPct === 0;
    const sfxMuted = playAudio.isSfxMuted();
    const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
    const sfxOff = sfxMuted || sfxPct === 0;
    const voiceMuted = playAudio.isVoiceMuted();
    const voicePct = Math.round(playAudio.getVoiceVolume() * 100);

    const row = (opts: {
      id: string;
      label: string;
      desc: string;
      enabled: boolean;
      pct: number;
      preview?: string;
      isMaster?: boolean;
      isMasterSub?: boolean;
      isSfxSub?: boolean;
    }) => {
      const parentDim = Boolean((opts.isMasterSub && masterOff) || (opts.isSfxSub && (masterOff || sfxOff)));
      const rowCls = [
        'pr-play-audio-row',
        opts.isMaster ? 'is-master-row' : '',
        opts.enabled ? '' : 'is-off',
        parentDim ? 'is-master-muted' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const labelBody = isCompact
        ? `<strong>${opts.label}</strong>`
        : `<span><strong>${opts.label}</strong><small class="pr-muted">${opts.desc}</small></span>`;
      return `
      <div class="${rowCls}" data-audio-ch-row="${opts.id}"${opts.isMasterSub ? ' data-audio-master-sub="1"' : ''}${opts.isSfxSub ? ' data-audio-sfx-sub="1"' : ''}${isCompact ? ` title="${opts.desc}"` : ''}>
        <label class="pr-play-audio-lbl">
          <input type="checkbox" data-audio-ch-tog="${opts.id}"${opts.enabled ? ' checked' : ''} />
          ${labelBody}
        </label>
        <div class="pr-play-audio-ctrl">
          <input type="range" class="pr-play-vol-slider" data-audio-ch-vol="${opts.id}" min="0" max="100" value="${opts.pct}"${opts.enabled && !parentDim ? '' : ' disabled'} aria-label="${opts.label}" />
          <span class="pr-play-audio-pct" data-audio-ch-pct="${opts.id}">${opts.pct}%</span>
          ${
            opts.preview
              ? `<button type="button" class="pr-btn pr-btn-ghost pr-play-audio-test" data-audio-preview="${opts.preview}" title="미리듣기" aria-label="미리듣기">▶</button>`
              : `<span class="pr-play-audio-test-spacer" aria-hidden="true"></span>`
          }
        </div>
      </div>
    `;
    };

    const masterRowHtml = isLobby
      ? `${row({
          id: 'master',
          label: '마스터 볼륨',
          desc: '전체 사운드 볼륨 조절',
          enabled: !masterMuted,
          pct: masterPct,
          isMaster: true,
        })}<div class="pr-play-audio-sep" aria-hidden="true"></div>`
      : '';

    const groupRowsHtml = `${row({
      id: 'master_sfx',
      label: isCompact ? '효과음' : '전체 효과음',
      desc: '타패·알림·평가 효과음 전체 볼륨',
      enabled: !sfxMuted,
      pct: sfxPct,
      isMasterSub: true,
    })}${row({
      id: 'master_voice',
      label: isCompact ? '발성 음성' : '음성 호출',
      desc: '리치·치·퐁·깡·론·쯔모 음성',
      enabled: !voiceMuted,
      pct: voicePct,
      preview: 'voice',
      isMasterSub: true,
    })}<div class="pr-play-audio-sep" aria-hidden="true"></div>`;

    const summaryTitle = isLobby ? '사운드 설정' : '세부 음량';
    const summarySub = masterOff
      ? '전체 꺼짐'
      : isLobby
        ? `마스터 ${masterPct}%`
        : `효과 ${sfxMuted ? 0 : sfxPct}% · 음성 ${voiceMuted ? 0 : voicePct}%`;

    return `
      <details class="pr-play-audio-mixer${isCompact ? ' is-compact' : ''}${masterOff ? ' is-master-muted' : ''}" id="pr-play-audio-mixer" data-audio-mixer-variant="${variant}"${this.audioMixerOpen ? ' open' : ''}>
        <summary class="pr-play-audio-summary">
          <span class="pr-play-audio-summary-head">
            <strong>${summaryTitle}</strong>
            <span class="pr-muted" data-audio-mixer-sub="1">${summarySub}</span>
          </span>
        </summary>
        ${
          this.audioMixerOpen
            ? `<div class="pr-play-audio-list">
          ${masterRowHtml}
          ${groupRowsHtml}
          ${row({
            id: 'tile',
            label: isCompact ? '타패 · 리치' : '타패 · 리치 소리',
            desc: '패를 버리거나 리치할 때 나는 소리',
            enabled: ch.tileEnabled,
            pct: Math.round(ch.tileVolume * 100),
            preview: 'tile',
            isSfxSub: true,
          })}
          ${row({
            id: 'callPrompt',
            label: isCompact ? '후로 · 론' : '후로 · 론 알림음',
            desc: '울거나 론할 수 있는 패가 나왔을 때 알림',
            enabled: ch.callPromptEnabled,
            pct: Math.round(ch.callPromptVolume * 100),
            preview: 'call',
            isSfxSub: true,
          })}
          ${row({
            id: 'coachMatch',
            label: isCompact ? 'AI 일치' : 'AI 일치 정답음',
            desc: '켜면 연속 일치 콤보에 따라 음정이 높아져요',
            enabled: ch.coachMatchEnabled,
            pct: Math.round(ch.coachMatchVolume * 100),
            preview: 'match',
            isSfxSub: true,
          })}
          ${row({
            id: 'coachBlunder',
            label: isCompact ? 'AI 악수' : 'AI 악수 효과음',
            desc: '버린 직후 악수 판정 시 힘 빠지는 효과음',
            enabled: ch.coachBlunderEnabled,
            pct: Math.round(ch.coachBlunderVolume * 100),
            preview: 'blunder',
            isSfxSub: true,
          })}
        </div>`
            : ''
        }
      </details>
    `;
  }

  private syncAudioUiState(): void {
    if (!this.container) return;
    const masterMuted = playAudio.isMasterMuted();
    const masterPct = Math.round(playAudio.getMasterVolume() * 100);
    const masterOff = masterMuted || masterPct === 0;
    const sfxMuted = playAudio.isSfxMuted();
    const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
    const sfxOff = sfxMuted || sfxPct === 0;
    const voiceMuted = playAudio.isVoiceMuted();
    const voicePct = Math.round(playAudio.getVoiceVolume() * 100);
    const voiceOff = voiceMuted || voicePct === 0;
    const allOff = playAudio.isAllMuted() || masterOff || (sfxOff && voiceOff);

    // Sync Master sliders, readouts, wrappers, mute buttons
    this.container.querySelectorAll<HTMLInputElement>('[data-play-master-slider]').forEach((el) => {
      if (el.value !== String(masterPct)) el.value = String(masterPct);
      el.disabled = masterMuted;
      el.title = `마스터 ${masterPct}%`;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-master-pct]').forEach((el) => {
      el.textContent = `${masterPct}%`;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-master-wrap]').forEach((el) => {
      el.classList.toggle('is-muted', masterOff);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-master]').forEach((btn) => {
      btn.classList.toggle('is-on', !masterOff);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-vol-pop-btn]').forEach((btn) => {
      btn.classList.toggle('is-active', !allOff);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-sfx]').forEach((btn) => {
      btn.classList.toggle('is-on', !sfxOff && !masterOff);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-voice]').forEach((btn) => {
      btn.classList.toggle('is-on', !voiceOff && !masterOff);
    });

    // Sync SFX sliders, readouts, wrappers (popover)
    this.container.querySelectorAll<HTMLInputElement>('[data-play-sfx-slider]').forEach((el) => {
      if (el.value !== String(sfxPct)) el.value = String(sfxPct);
      el.disabled = sfxMuted || masterOff;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-sfx-pct]').forEach((el) => {
      el.textContent = `${sfxPct}%`;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-sfx-wrap]').forEach((el) => {
      el.classList.toggle('is-muted', sfxOff);
      el.classList.toggle('is-master-muted', masterOff);
    });

    // Sync Voice sliders, readouts, wrappers (popover)
    this.container.querySelectorAll<HTMLInputElement>('[data-play-voice-slider]').forEach((el) => {
      if (el.value !== String(voicePct)) el.value = String(voicePct);
      el.disabled = voiceMuted || masterOff;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-voice-pct]').forEach((el) => {
      el.textContent = `${voicePct}%`;
    });
    this.container.querySelectorAll<HTMLElement>('[data-play-voice-wrap]').forEach((el) => {
      el.classList.toggle('is-muted', voiceOff);
      el.classList.toggle('is-master-muted', masterOff);
    });

    // Sync mixer rows & summary
    const details = this.container.querySelector<HTMLElement>('#pr-play-audio-mixer');
    if (details) {
      details.classList.toggle('is-master-muted', masterOff);
      const variant = details.dataset.audioMixerVariant || 'dock';
      const subEl = details.querySelector<HTMLElement>('[data-audio-mixer-sub]');
      if (subEl) {
        subEl.textContent = masterOff
          ? '전체 꺼짐'
          : variant === 'lobby'
            ? `마스터 ${masterPct}%`
            : `효과 ${sfxMuted ? 0 : sfxPct}% · 음성 ${voiceMuted ? 0 : voicePct}%`;
      }
    }

    const syncMixerRow = (id: string, pct: number, enabled: boolean, parentDim: boolean) => {
      const rowEl = this.container?.querySelector<HTMLElement>(`[data-audio-ch-row="${id}"]`);
      if (!rowEl) return;
      rowEl.classList.toggle('is-off', !enabled);
      rowEl.classList.toggle('is-master-muted', parentDim);
      const cb = rowEl.querySelector<HTMLInputElement>('[data-audio-ch-tog]');
      if (cb) cb.checked = enabled;
      const sl = rowEl.querySelector<HTMLInputElement>('[data-audio-ch-vol]');
      if (sl) {
        if (sl.value !== String(pct)) sl.value = String(pct);
        sl.disabled = parentDim || !enabled;
      }
      const pctEl = rowEl.querySelector<HTMLElement>('[data-audio-ch-pct]');
      if (pctEl) pctEl.textContent = `${pct}%`;
    };

    syncMixerRow('master', masterPct, !masterMuted, false);
    syncMixerRow('master_sfx', sfxPct, !sfxMuted, masterOff);
    syncMixerRow('master_voice', voicePct, !voiceMuted, masterOff);

    this.container.querySelectorAll<HTMLElement>('[data-audio-sfx-sub="1"]').forEach((subRow) => {
      const dim = masterOff || sfxOff;
      subRow.classList.toggle('is-master-muted', dim);
      const cb = subRow.querySelector<HTMLInputElement>('[data-audio-ch-tog]');
      const sl = subRow.querySelector<HTMLInputElement>('[data-audio-ch-vol]');
      if (sl) sl.disabled = dim || !(cb?.checked ?? true);
    });
  }

  private bindAudioMixerEvents(): void {
    if (!this.container) return;
    const details = this.container.querySelector<HTMLDetailsElement>('#pr-play-audio-mixer');
    if (details) {
      details.addEventListener('toggle', () => {
        if (this.audioMixerOpen !== details.open) {
          this.audioMixerOpen = details.open;
          this.render();
        }
      });
    }
    if (!this.audioMixerOpen) return;

    this.container.querySelectorAll<HTMLInputElement>('[data-audio-ch-tog]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.audioChTog || '';
        const on = cb.checked;
        if (id === 'master') playAudio.setMasterMuted(!on);
        else if (id === 'master_sfx') playAudio.setSfxMuted(!on);
        else if (id === 'master_voice') playAudio.setVoiceMuted(!on);
        else if (id === 'tile') playAudio.setChannelPrefs({ tileEnabled: on });
        else if (id === 'callPrompt') playAudio.setChannelPrefs({ callPromptEnabled: on });
        else if (id === 'coachMatch') playAudio.setChannelPrefs({ coachMatchEnabled: on });
        else if (id === 'coachBlunder') playAudio.setChannelPrefs({ coachBlunderEnabled: on });

        const rowEl = this.container?.querySelector<HTMLElement>(`[data-audio-ch-row="${id}"]`);
        rowEl?.classList.toggle('is-off', !on);
        this.syncAudioUiState();
      });
    });

    this.container.querySelectorAll<HTMLInputElement>('[data-audio-ch-vol]').forEach((sl) => {
      sl.addEventListener('input', () => {
        const id = sl.dataset.audioChVol || '';
        const pct = Math.max(0, Math.min(100, Number(sl.value) || 0));
        const vol = pct / 100;
        if (id === 'master') playAudio.setMasterVolume(vol);
        else if (id === 'master_sfx') playAudio.setSfxVolume(vol);
        else if (id === 'master_voice') playAudio.setVoiceVolume(vol);
        else if (id === 'tile') playAudio.setChannelPrefs({ tileVolume: vol });
        else if (id === 'callPrompt') playAudio.setChannelPrefs({ callPromptVolume: vol });
        else if (id === 'coachMatch') playAudio.setChannelPrefs({ coachMatchVolume: vol });
        else if (id === 'coachBlunder') playAudio.setChannelPrefs({ coachBlunderVolume: vol });

        const pctEl = this.container?.querySelector<HTMLElement>(`[data-audio-ch-pct="${id}"]`);
        if (pctEl) pctEl.textContent = `${pct}%`;
        this.syncAudioUiState();
      });
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-audio-preview]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.audioPreview || '';
        if (kind === 'voice') {
          playAudio.playVoice('riichi', true);
        } else if (kind === 'tile') {
          playAudio.playTileDiscard(false, true);
        } else if (kind === 'call') {
          playAudio.playCallPrompt(false, true);
        } else if (kind === 'match') {
          this.matchPreviewCombo = (this.matchPreviewCombo % 6) + 1;
          playAudio.playCoachMatch(this.matchPreviewCombo, true);
        } else if (kind === 'blunder') {
          playAudio.playCoachBlunder(true);
        }
      });
    });
  }

  private renderLobby(): void {
    if (!this.container) return;
    // Preserve horizontal scroll offsets of model-chip strips across re-renders
    const prevRowScrolls = new Map<string, number>();
    this.container.querySelectorAll<HTMLElement>('.pr-play-mchip-row[data-mchip-row]').forEach((row) => {
      const id = row.dataset.mchipRow;
      if (id) prevRowScrolls.set(id, row.scrollLeft);
    });
    this.syncPoolDefaults();
    const opts = buildLiveAiOptions(this.cb.getModels(), this.mode);
    const allModels = this.cb.getModels();
    const has4p = buildLiveAiOptions(allModels, '4p').length > 0;
    const has3p = buildLiveAiOptions(allModels, '3p').length > 0;

    const activeSlotKeys = (): string[] =>
      this.assignMode === 'random'
        ? this.mode === '3p'
          ? [this.randomBotKeys[0], this.randomBotKeys[1]]
          : [this.randomBotKeys[0], this.randomBotKeys[1], this.randomBotKeys[2]]
        : this.mode === '3p'
          ? [this.customSeatKeys.kamicha, this.customSeatKeys.shimocha]
          : [this.customSeatKeys.kamicha, this.customSeatKeys.toimen, this.customSeatKeys.shimocha];

    const slotKeysNow = activeSlotKeys();
    const allMatchKey = (k: string) => slotKeysNow.length > 0 && slotKeysNow.every((x) => x === k);
    const engineCls = (o: LiveAiOption) => {
      if (o.model.engine === 'prism') return 'is-prism';
      if (o.model.engine === 'pxr') return 'is-pxr';
      const b = String(o.bot || '').toLowerCase();
      return b === 'a' || b === 'b' || b === 'c' || b === 'h'
        ? `is-miai is-miai-${b}`
        : 'is-miai';
    };

    const miaiOpts = opts.filter((o) => o.model.engine === 'miai');
    const miaiCOpt = miaiOpts.find((o) => o.bot === 'C');
    const miaiHOpt = miaiOpts.find((o) => o.bot === 'H');
    const lightOpts = opts.filter((o) => o.model.engine !== 'miai');
    const hasLightAndMiai = miaiOpts.length > 0 && lightOpts.length > 0;
    const distinctEngines = Array.from(new Set(opts.map((o) => o.model.engine)));
    const optByKey = new Map(opts.map((o) => [o.key, o]));
    const resolvedSlots = slotKeysNow
      .map((k) => optByKey.get(k))
      .filter((x): x is LiveAiOption => Boolean(x));
    const isMiaiMixActive =
      miaiOpts.length >= 2 &&
      resolvedSlots.length === slotKeysNow.length &&
      resolvedSlots.every((o) => o.model.engine === 'miai') &&
      new Set(resolvedSlots.map((o) => o.bot || o.key)).size >= 2;
    const isMultiEngineActive =
      distinctEngines.length >= 2 &&
      resolvedSlots.length === slotKeysNow.length &&
      new Set(resolvedSlots.map((o) => o.model.engine)).size >= 2;
    const quickFillHtml =
      opts.length > 0
        ? `
          <div class="pr-play-quickfill">
            <span class="pr-play-qf-lbl">빠른 프리셋</span>
            <div class="pr-play-mchip-wrap">
              <div class="pr-play-mchip-row" data-mchip-row="quickfill">
                ${
                  hasLightAndMiai
                    ? `<button type="button" class="pr-play-mchip${allMatchKey('random') && this.excludeMiaiInRandom ? ' is-active' : ''}" id="pr-play-fill-no-miai-random" title="Miai를 제외하고 Prism·PxR 중에서 랜덤 배치해요">Miai 제외 랜덤</button>`
                    : ''
                }
                <button type="button" class="pr-play-mchip${allMatchKey('random') && (!hasLightAndMiai || !this.excludeMiaiInRandom) ? ' is-active' : ''}" data-play-fill-all="random">전부 랜덤</button>
                <button type="button" class="pr-play-mchip" id="pr-play-bots-shuffle">랜덤 조합</button>
                ${
                  miaiOpts.length >= 2
                    ? `<button type="button" class="pr-play-mchip is-miai${isMiaiMixActive ? ' is-active' : ''}" id="pr-play-fill-miai-mix">A·B·C 혼합</button>`
                    : ''
                }
                ${
                  miaiCOpt
                    ? `<button type="button" class="pr-play-mchip is-miai is-miai-c${allMatchKey(miaiCOpt.key) ? ' is-active' : ''}" data-play-fill-all="${esc(miaiCOpt.key)}">전원 Miai C</button>`
                    : ''
                }
                ${
                  miaiHOpt
                    ? `<button type="button" class="pr-play-mchip is-miai is-miai-h${allMatchKey(miaiHOpt.key) ? ' is-active' : ''}" data-play-fill-all="${esc(miaiHOpt.key)}">전원 Miai H</button>`
                    : ''
                }
                ${
                  distinctEngines.length >= 2
                    ? `<button type="button" class="pr-play-mchip${isMultiEngineActive ? ' is-active' : ''}" id="pr-play-fill-multi-engine">다중 AI 혼합</button>`
                    : ''
                }
                ${opts
                  .filter((o) => o.key !== miaiCOpt?.key && o.key !== miaiHOpt?.key)
                  .map(
                    (o) =>
                      `<button type="button" class="pr-play-mchip ${engineCls(o)}${allMatchKey(o.key) ? ' is-active' : ''}" data-play-fill-all="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        `
        : '';

    const isMobileLobby = this.isMobileLiveDevice();
    const primaryMobileRecOpt =
      opts.find((o) => o.model.engine === 'prism' && o.modelVersion.toLowerCase() === 'epsilon-prism-v4-balance') ||
      opts.find((o) => o.model.engine === 'prism' && !isPrismV3LegacyVersion(o.modelVersion, this.mode)) ||
      opts.find((o) => o.model.engine === 'pxr');
    const primaryMobileRecKey = primaryMobileRecOpt?.key ?? '';
    const chipTagFor = (o: LiveAiOption) => {
      if (o.model.engine === 'prism' && isPrismV3LegacyVersion(o.modelVersion, this.mode)) {
        return '<em class="pr-play-legacy-tag">구버전</em>';
      }
      if (isMobileLobby && primaryMobileRecKey && o.key === primaryMobileRecKey) {
        return '<em class="pr-play-rec-tag">권장</em>';
      }
      return '';
    };
    const mobileModelTipHtml =
      isMobileLobby && miaiOpts.length > 0
        ? `<p class="pr-play-mobile-tip">모바일에서는 가볍고 빠른 Prism v4나 PxR을 추천해요. Miai는 모델이 무거워 버벅일 수 있어요.</p>`
        : '';
    const botToggleRowHtml = (idx: 0 | 1 | 2, title: string) => {
      const cur = this.randomBotKeys[idx] || 'random';
      return `
        <div class="pr-play-slot-row">
          <span class="pr-play-slot-lbl">${esc(title)}</span>
          <div class="pr-play-mchip-wrap">
            <div class="pr-play-mchip-row" data-mchip-row="bot-${idx}">
              <button type="button" class="pr-play-mchip${cur === 'random' ? ' is-active' : ''}" data-play-bot-pick="${idx}" data-play-key="random">랜덤</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${o.model.engine === 'prism' && isPrismV3LegacyVersion(o.modelVersion, this.mode) ? ' is-legacy' : ''}${cur === o.key ? ' is-active' : ''}" data-play-bot-pick="${idx}" data-play-key="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}${chipTagFor(o)}</button>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      `;
    };

    const seatToggleRowHtml = (rel: 'shimocha' | 'toimen' | 'kamicha', title: string) => {
      const cur = this.customSeatKeys[rel] || 'random';
      return `
        <div class="pr-play-slot-row">
          <span class="pr-play-slot-lbl">${esc(title)}</span>
          <div class="pr-play-mchip-wrap">
            <div class="pr-play-mchip-row" data-mchip-row="seat-${rel}">
              <button type="button" class="pr-play-mchip${cur === 'random' ? ' is-active' : ''}" data-play-seat-pick="${rel}" data-play-key="random">랜덤</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${o.model.engine === 'prism' && isPrismV3LegacyVersion(o.modelVersion, this.mode) ? ' is-legacy' : ''}${cur === o.key ? ' is-active' : ''}" data-play-seat-pick="${rel}" data-play-key="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}${chipTagFor(o)}</button>`,
                )
                .join('')}
            </div>
          </div>
        </div>
      `;
    };

    const coachPillsHtml =
      opts.length === 0
        ? `<span class="pr-muted" style="font-size:0.82rem">설치된 모델 없음</span>`
        : `
          <div class="pr-play-mchip-wrap">
            <div class="pr-play-mchip-row" data-mchip-row="coach">
              <button type="button" class="pr-play-mchip${this.coachModelKey === 'auto' ? ' is-active' : ''}" data-play-coach-pick="auto">자동</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${o.model.engine === 'prism' && isPrismV3LegacyVersion(o.modelVersion, this.mode) ? ' is-legacy' : ''}${this.coachModelKey === o.key ? ' is-active' : ''}" data-play-coach-pick="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}${chipTagFor(o)}</button>`,
                )
                .join('')}
            </div>
          </div>
        `;

    const noModelsHtml = `
      <div class="pr-empty" style="padding:18px;margin-top:10px">
        ${this.mode.toUpperCase()} 로컬 모델이 아직 없습니다.<br/>
        <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-goto-models" style="margin-top:10px">로컬 모델 내려받기 →</button>
      </div>
    `;

    const fmtMatchDate = (ts: number) => {
      try {
        const d = new Date(ts);
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } catch {
        return '';
      }
    };

    const historyHtml =
      this.savedMatches.length === 0
        ? ''
        : `
          <div class="pr-play-opp-box pr-play-hist-box">
            <div class="pr-play-hist-head">
              <strong>최근 AI 대국 기록</strong>
              <span class="pr-muted" style="font-size:0.75rem">${this.savedMatches.length}건 · 비트 압축 자동 저장</span>
            </div>
            <div class="pr-play-hist-list">
              ${this.savedMatches
                .slice(0, 12)
                .map((m) => {
                  const lenLbl =
                    m.match_length === 'single' ? '1국' : m.match_length === 'east' ? '동풍' : '반장';
                  const myScore = m.scores[m.human_seat] ?? 0;
                  const rank =
                    1 +
                    m.scores.filter((sc, idx) => idx !== m.human_seat && sc > myScore).length;
                  const kb =
                    m.compressed_bytes >= 1024
                      ? `${(m.compressed_bytes / 1024).toFixed(1)} KB`
                      : `${m.compressed_bytes} B`;
                  const ratio =
                    m.raw_bytes > 0
                      ? Math.max(0, Math.round((1 - m.compressed_bytes / m.raw_bytes) * 100))
                      : 0;
                  const opps = m.seat_names
                    .filter((_, idx) => idx !== m.human_seat)
                    .join(' · ');
                  return `
                    <div class="pr-play-hist-row">
                      <div class="pr-play-hist-meta">
                        <div class="pr-play-hist-top">
                          <span class="pr-pill">${m.mode.toUpperCase()} · ${lenLbl}</span>
                          <strong>${rank}위 (${myScore.toLocaleString()})</strong>
                          <span class="pr-muted">${m.round_count}국${m.finished ? '' : ' (중단)'}</span>
                          <span class="pr-play-hist-size" title="원본 ${m.raw_bytes.toLocaleString()}B → PME3 ${m.compressed_bytes.toLocaleString()}B (${ratio}% 압축)">${kb}</span>
                        </div>
                        <div class="pr-play-hist-sub">
                          <span>${fmtMatchDate(m.updated_at)}</span>
                          <span>vs ${esc(opps)}</span>
                        </div>
                      </div>
                      <div class="pr-play-hist-acts">
                        ${this.cb.onOpenRawPaipuViewer ? `<button type="button" class="pr-btn pr-btn-sm" data-play-hist-view="${esc(m.id)}">패보 보기</button>` : ''}
                        <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-play-hist-review="${esc(m.id)}">AI 복기</button>
                        <button type="button" class="pr-btn pr-btn-sm" data-play-hist-jsonl="${esc(m.id)}">JSONL 저장</button>
                        <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" data-play-hist-del="${esc(m.id)}" title="기록 삭제">삭제</button>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          </div>
        `;

    const resumeBannerHtml = (() => {
      const cp = this.savedCheckpoint;
      if (!cp || !cp.snapshot || cp.snapshot.phase === 'match_end') return '';
      const sn = cp.snapshot;
      const pnum = sn.mode === '3p' ? 3 : 4;
      const windIdx = Math.min(3, Math.floor(sn.roundNo / pnum));
      const windKo = ['동', '남', '서', '북'][windIdx] ?? '동';
      const kNum = (sn.roundNo % pnum) + 1;
      const lenLbl = sn.matchLength === 'single' ? '1국' : sn.matchLength === 'east' ? '동풍전' : '반장전';
      const myScore = sn.scores[cp.human_seat] ?? 0;
      const opps = sn.seatConfigs
        .filter((c) => c.seat !== cp.human_seat)
        .map((c) => c.name)
        .join(' · ');
      return `
        <div class="pr-play-resume-banner">
          <div class="pr-play-resume-meta">
            <div class="pr-play-resume-title">
              <span class="pr-pill">${sn.mode.toUpperCase()} · ${lenLbl}</span>
              <strong>진행 중인 대국 · ${windKo}${kNum}국${sn.honba > 0 ? ` ${sn.honba}본장` : ''}</strong>
              <span>내 점수 <b>${myScore.toLocaleString()}</b></span>
            </div>
            <div class="pr-play-resume-sub">
              ${fmtMatchDate(cp.updated_at)} 저장 · 남은 패 ${sn.wall.length}매 · vs ${esc(opps)}
            </div>
          </div>
          <div class="pr-play-resume-acts">
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-resume-btn">▶ 이어하기</button>
            <button type="button" class="pr-btn pr-btn-sm" id="pr-play-resume-clear">삭제</button>
          </div>
        </div>
      `;
    })();

    if (!this.tileSvgsPreloaded && typeof Image !== 'undefined') {
      this.tileSvgsPreloaded = true;
      const codes = [
        '1m','2m','3m','4m','5m','0m','6m','7m','8m','9m',
        '1p','2p','3p','4p','5p','0p','6p','7p','8p','9p',
        '1s','2s','3s','4s','5s','0s','6s','7s','8s','9s',
        'E','S','W','N','P','F','C',
      ];
      for (const c of codes) {
        const im = new Image();
        im.src = `/portal/tiles/${c}.svg`;
      }
    }

    const preserved3dCanvas =
      this.tilt3d && this.table3dCanvasEl && this.table3dRenderer ? this.table3dCanvasEl : null;

    const playV4BannerHtml = (() => {
      const hasV4 = allModels.some((m) => m.engine === 'prism' && isPrismV4Version(m.version, m.mode));
      if (hasV4) return '';
      try {
        if (localStorage.getItem('pr_prism_v4_tip_dismissed_v1') === '1') return '';
      } catch {
        // ignore
      }
      const hasLegacyV3 = allModels.some(
        (m) => m.engine === 'prism' && isPrismV3LegacyVersion(m.version, m.mode),
      );
      const descTxt = hasLegacyV3
        ? '기존 Prism 3.0보다 훨씬 강한 새 버전이에요. Balance · Defense · Attack 3종을 설치해 대국해 보세요.'
        : '새 버전 Epsilon-Prism 4.0 모델이 추가됐어요. Balance · Defense · Attack 스타일별 모델로 대국해 보세요.';
      return `
        <div class="pr-v4-guide-strip" id="pr-play-v4-guide">
          <div class="pr-v4-guide-text">
            <strong>Prism 4.0이 새로 나왔어요</strong>
            <span>${descTxt}</span>
          </div>
          <div class="pr-v4-guide-acts">
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-v4-goto-models">Prism 4.0 설치하기</button>
            <button type="button" class="pr-error-close" id="pr-play-v4-dismiss" aria-label="안내 닫기">×</button>
          </div>
        </div>
      `;
    })();

    this.container.innerHTML = `
      <section class="pr-card pr-play-lobby">
        <div class="pr-card-head">
          <h2>AI 실시간 대국</h2>
          <div style="display:inline-flex;align-items:center;gap:6px;">
            <button type="button" class="pr-btn pr-btn-sm" id="pr-play-reset-prefs" title="대국 설정 및 AI 조합을 기본값으로 초기화">초기화</button>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-start-btn-top" ${opts.length === 0 ? 'disabled' : ''}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>
              <span>대국 시작</span>
            </button>
          </div>
        </div>
        <p class="pr-muted" style="font-size:0.82rem;margin:-4px 0 12px">내 기기에 저장된 AI로 서버 연결 없이 바로 대국할 수 있어요.</p>
        ${playV4BannerHtml}
        ${resumeBannerHtml}

        <div class="pr-play-lobby-grid">
          <div class="pr-play-group">
            <span class="pr-play-lbl">인원</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.mode === '4p' ? ' active' : ''}" data-play-mode="4p">4인 마작${has4p ? '' : ' (없음)'}</button>
              <button type="button" class="seg-btn${this.mode === '3p' ? ' active' : ''}" data-play-mode="3p">3인 마작${has3p ? '' : ' (없음)'}</button>
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">대국 형식</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.matchLength === 'single' ? ' active' : ''}" data-play-len="single">일국전</button>
              <button type="button" class="seg-btn${this.matchLength === 'east' ? ' active' : ''}" data-play-len="east">동풍전</button>
              <button type="button" class="seg-btn${this.matchLength === 'south' ? ' active' : ''}" data-play-len="south">반장전</button>
            </div>
            ${
              this.matchLength !== 'single'
                ? `<label class="pr-check-inline" style="margin-top:2px">
                    <input type="checkbox" id="pr-play-west-ext"${this.allowWestExtension ? ' checked' : ''} />
                    <span>${this.matchLength === 'east' ? '남입 허용' : '서입 허용'} · ${this.mode === '3p' ? '4만점' : '3만점'} 미만</span>
                  </label>`
                : ''
            }
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">내 시작 자리</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.humanSeatChoice === 'random' ? ' active' : ''}" data-play-hseat="random">랜덤</button>
              <button type="button" class="seg-btn${this.humanSeatChoice === 'east' ? ' active' : ''}" data-play-hseat="east">동가</button>
              <button type="button" class="seg-btn${this.humanSeatChoice === 'south' ? ' active' : ''}" data-play-hseat="south">남가</button>
              <button type="button" class="seg-btn${this.humanSeatChoice === 'west' ? ' active' : ''}" data-play-hseat="west">서가</button>
              ${
                this.mode === '4p'
                  ? `<button type="button" class="seg-btn${this.humanSeatChoice === 'north' ? ' active' : ''}" data-play-hseat="north">북가</button>`
                  : ''
              }
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">AI 속도</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.aiPace === 'instant' ? ' active' : ''}" data-play-pace="instant">즉시</button>
              <button type="button" class="seg-btn${this.aiPace === 'fast' ? ' active' : ''}" data-play-pace="fast">빠름</button>
              <button type="button" class="seg-btn${this.aiPace === 'normal' ? ' active' : ''}" data-play-pace="normal">보통</button>
              <button type="button" class="seg-btn${this.aiPace === 'slow' ? ' active' : ''}" data-play-pace="slow">느림</button>
              <button type="button" class="seg-btn${this.aiPace === 'natural' ? ' active' : ''}" data-play-pace="natural" title="상황·고민 정도에 따라 사람처럼 자연스럽게 딜레이">자연</button>
            </div>
          </div>
        </div>

        <div class="pr-play-opp-box">
          <div class="pr-play-opp-head">
            <div class="seg">
              <button type="button" class="seg-btn${this.assignMode === 'random' ? ' active' : ''}" data-play-assign="random">랜덤 자리 배치</button>
              <button type="button" class="seg-btn${this.assignMode === 'custom' ? ' active' : ''}" data-play-assign="custom">상가 · 대면 · 하가 지정</button>
            </div>
            <div class="pr-play-opp-checks">
              ${
                hasLightAndMiai
                  ? `<label class="pr-check-inline" title="랜덤과 랜덤 조합에서 Miai를 제외하고 가벼운 모델만 뽑아요">
                       <input type="checkbox" id="pr-play-exclude-miai-random"${this.excludeMiaiInRandom ? ' checked' : ''} />
                       <span>랜덤에서 Miai 제외</span>
                     </label>`
                  : ''
              }
              <label class="pr-check-inline">
                <input type="checkbox" id="pr-play-hide-opp"${this.hideOpponentNames ? ' checked' : ''} />
                <span>상대 AI 이름 숨기기</span>
              </label>
            </div>
          </div>

          ${
            opts.length === 0
              ? noModelsHtml
              : `
                ${quickFillHtml}
                ${mobileModelTipHtml}
                <div class="pr-play-slot-list">
                  ${
                    this.assignMode === 'random'
                      ? `
                        ${botToggleRowHtml(0, 'Bot 1')}
                        ${botToggleRowHtml(1, 'Bot 2')}
                        ${this.mode === '4p' ? botToggleRowHtml(2, 'Bot 3') : ''}
                      `
                      : `
                        ${seatToggleRowHtml('kamicha', '상가 (왼쪽)')}
                        ${this.mode === '4p' ? seatToggleRowHtml('toimen', '대면 (맞은편)') : ''}
                        ${seatToggleRowHtml('shimocha', '하가 (오른쪽)')}
                      `
                  }
                </div>
              `
          }
        </div>

        <div class="pr-play-opp-box">
          <div class="pr-play-group" style="margin-bottom:12px">
            <span class="pr-play-lbl">실시간 평가 AI (내 평가)</span>
            ${coachPillsHtml}
          </div>
          <div class="pr-play-trainer-grid">
            <div class="pr-play-group">
              <span class="pr-play-lbl">실시간 AI 표시</span>
              <div class="seg">
                <button type="button" class="seg-btn${this.liveCoachMode === 'off' ? ' active' : ''}" data-play-coach-mode="off">OFF</button>
                <button type="button" class="seg-btn${this.liveCoachMode === 'after' ? ' active' : ''}" data-play-coach-mode="after">버린 직후</button>
                <button type="button" class="seg-btn${this.liveCoachMode === 'always' ? ' active' : ''}" data-play-coach-mode="always">항상 표시</button>
              </div>
            </div>
            <div class="pr-play-group">
              <span class="pr-play-lbl">악수(Blunder) 기준</span>
              <div class="seg">
                ${([1, 3, 5, 10] as const)
                  .map(
                    (pct) =>
                      `<button type="button" class="seg-btn${this.blunderThresholdPct === pct ? ' active' : ''}" data-play-blunder-pct="${pct}">${pct}%</button>`,
                  )
                  .join('')}
              </div>
            </div>
            <div class="pr-play-group">
              <span class="pr-play-lbl">버리기 조작</span>
              <div class="seg">
                <button type="button" class="seg-btn${this.discardControl === 'auto' ? ' active' : ''}" data-play-discard-ctrl="auto" title="PC는 1탭, 모바일은 2탭으로 기기에 맞춰 자동 적용해요.">${this.isAutoDoubleTapDevice() ? '자동(2탭)' : '자동(1탭)'}</button>
                <button type="button" class="seg-btn${this.discardControl === 'double' ? ' active' : ''}" data-play-discard-ctrl="double">2탭</button>
                <button type="button" class="seg-btn${this.discardControl === 'single' ? ' active' : ''}" data-play-discard-ctrl="single">1탭</button>
              </div>
            </div>
            <div class="pr-play-group">
              <span class="pr-play-lbl">대국 연출</span>
              <div class="seg">
                <button type="button" class="seg-btn${this.visualMode === 'motion' ? ' active' : ''}" data-play-visual-mode="motion" title="타패 이동과 손패 정렬 모션을 함께 보여줘요.">기본</button>
                <button type="button" class="seg-btn${this.visualMode === 'classic' ? ' active' : ''}" data-play-visual-mode="classic" title="이동 모션 없이 가볍고 깔끔하게 표시해요.">간소화</button>
              </div>
            </div>
          </div>

          <div class="pr-play-assist-list">
            ${(() => {
              const eyedropperSvg = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>`;
              const resetColorSvg = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
              const isDefaultColors = this.isDefaultColorPrefs();
              const matPickVal = this.customMatColor || resolveMatTheme(this.tableMatTheme).swatch;
              const surPickVal =
                this.customSurroundColor ||
                resolve2DTableSurround({
                  matTheme: this.tableMatTheme,
                  customMatColor: this.getActiveCustomMatImage() ? '' : this.customMatColor,
                  imageDominantColor: this.getActiveCustomMatImage() ? this.customMatImageAvgColor : '',
                  darkTheme: document.documentElement.dataset.theme === 'dark',
                }).swatch;
              const backPickVal = this.customTileBackColor || resolveTileBackTheme(this.tileBackTheme).swatch;
              return `
            <div class="pr-play-theme-row">
              <span class="pr-play-lbl">탁자 색상 · 이미지</span>
              <div class="pr-play-swatches">
                ${(Object.keys(TABLE_MAT_THEMES) as TableMatThemeId[])
                  .map((id) => {
                    const m = TABLE_MAT_THEMES[id];
                    const on = !this.customMatColor && !this.getActiveCustomMatImage() && this.tableMatTheme === id;
                    return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-play-mat-theme="${id}" title="${esc(m.label)}" aria-label="${esc(m.label)}"><span class="pr-play-swatch-dot" style="background:${m.swatch}"></span></button>`;
                  })
                  .join('')}
                <label class="pr-play-swatch is-eyedropper${this.customMatColor && !this.getActiveCustomMatImage() ? ' is-active' : ''}" title="직접 색상 선택" aria-label="탁자 색상 직접 선택">
                  <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-mat-color="1" value="${esc(matPickVal)}" />
                  ${this.customMatColor && !this.getActiveCustomMatImage() ? `<span class="pr-play-swatch-dot" style="background:${esc(matPickVal)}"></span>` : ''}
                  ${eyedropperSvg}
                </label>
                ${this.customMatLibrary
                  .slice(0, 4)
                  .map((it) => {
                    const isOn = this.useCustomMatImage && this.activeCustomMatId === it.id;
                    return `<button type="button" class="pr-play-swatch is-dot-only${isOn ? ' is-active' : ''}" data-play-pick-mat-img="${esc(it.id)}" title="${esc(it.name)}"><span class="pr-play-swatch-dot is-img-thumb" style="background-image:url('${esc(it.dataUrl)}')"></span></button>`;
                  })
                  .join('')}
                <label class="pr-play-swatch" title="새 탁자 이미지 등록">
                  <input type="file" accept="image/*" class="pr-play-file-input" data-play-custom-mat-img="1" />
                  <span>+ 이미지</span>
                </label>
                <button type="button" class="pr-play-swatch" data-play-manage-mat-img="1" title="저장된 탁자 이미지 관리"><span>관리${this.customMatLibrary.length ? ` (${this.customMatLibrary.length})` : ''}</span></button>
              </div>
            </div>
            <div class="pr-play-theme-row">
              <span class="pr-play-lbl">탁자 바깥</span>
              <div class="pr-play-swatches">
                <button type="button" class="pr-play-swatch${!this.customSurroundColor ? ' is-active' : ''}" data-play-surround-auto="1" title="탁자 색상·이미지 및 다크/라이트 모드에 맞춰 자동 조화"><span>자동</span></button>
                <label class="pr-play-swatch is-eyedropper${this.customSurroundColor ? ' is-active' : ''}" title="탁자 바깥 색상 직접 선택" aria-label="탁자 바깥 색상 직접 선택">
                  <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-surround-color="1" value="${esc(surPickVal)}" />
                  ${this.customSurroundColor ? `<span class="pr-play-swatch-dot" style="background:${esc(surPickVal)}"></span>` : ''}
                  ${eyedropperSvg}
                </label>
              </div>
            </div>
            <div class="pr-play-theme-row">
              <span class="pr-play-lbl">패 배면 색상</span>
              <div class="pr-play-swatches">
                ${(Object.keys(TILE_BACK_THEMES) as TileBackThemeId[])
                  .map((id) => {
                    const tb = TILE_BACK_THEMES[id];
                    const on = !this.customTileBackColor && this.tileBackTheme === id;
                    return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-play-tile-back="${id}" title="${esc(tb.label)}" aria-label="${esc(tb.label)}"><span class="pr-play-swatch-dot" style="background:${tb.swatch}"></span></button>`;
                  })
                  .join('')}
                <label class="pr-play-swatch is-eyedropper${this.customTileBackColor ? ' is-active' : ''}" title="패 배면 색상 직접 선택" aria-label="패 배면 색상 직접 선택">
                  <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-tile-back="1" value="${esc(backPickVal)}" />
                  ${this.customTileBackColor ? `<span class="pr-play-swatch-dot" style="background:${esc(backPickVal)}"></span>` : ''}
                  ${eyedropperSvg}
                </label>
                <button type="button" class="pr-play-swatch pr-play-color-reset" data-play-reset-colors="1" title="탁자·바깥·배면 색상 선택을 기본값으로 초기화"${isDefaultColors ? ' disabled' : ''}>${resetColorSvg}<span>색상 초기화</span></button>
              </div>
            </div>`;
            })()}
            <label class="pr-play-assist-row">
              <div>
                <strong>3D 모드</strong>
                <span class="pr-muted">끄면 2D 평면 탁자 시점으로 전환해요</span>
              </div>
              <input type="checkbox" id="pr-play-tilt3d"${this.tilt3d ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>어시스트</strong>
                <span class="pr-muted">도라 강조 · 바닥 동일패 · 대기패 남은 매수 · 작혼에서 제공하는 어시스트 기능과 동일합니다</span>
              </div>
              <input type="checkbox" id="pr-play-assist-hl"${this.assistHighlight ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>방총률 · 위험도 표시</strong>
                <span class="pr-muted">손패 아래에 방총률과 위험도를 함께 보여줘요</span>
              </div>
              <input type="checkbox" id="pr-play-danger-bar"${this.showDangerBar ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>쯔모기리·테다시 구분</strong>
                <span class="pr-muted">버림패 음영과 쯔·테 표기로 쯔모기리와 테다시를 구분해요</span>
              </div>
              <input type="checkbox" id="pr-play-tsumogiri"${this.showTsumogiri ? ' checked' : ''} />
            </label>
            ${
              this.hasFinePointerDevice()
                ? `
            <label class="pr-play-assist-row">
              <div>
                <strong>우클릭 쯔모기리 · 패스</strong>
                <span class="pr-muted">우클릭으로 쯔모기리하거나 후로를 패스해요</span>
              </div>
              <input type="checkbox" id="pr-play-rc-quick"${this.rightClickQuickAction ? ' checked' : ''} />
            </label>`
                : ''
            }
            ${
              this.isTouchCapableDevice()
                ? `
            <label class="pr-play-assist-row">
              <div>
                <strong>더블탭 쯔모기리 · 패스</strong>
                <span class="pr-muted">탁자 빈 곳을 두 번 탭해 쯔모기리하거나 후로를 패스해요</span>
              </div>
              <input type="checkbox" id="pr-play-dt-quick"${this.doubleTapQuickAction ? ' checked' : ''} />
            </label>`
                : ''
            }
            ${this.renderAudioMixerHtml('lobby')}
          </div>
        </div>

        <div class="pr-play-start-row">
          <span class="pr-muted" style="font-size:0.84rem">대국 기록은 자동으로 저장되며, 언제든 AI 복기 화면으로 넘길 수 있어요.</span>
        </div>

        ${historyHtml}

        <div class="pr-play-start-fab">
          <button type="button" class="pr-btn pr-btn-primary pr-play-start-fab-btn" id="pr-play-start-btn" ${opts.length === 0 ? 'disabled' : ''}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>
            <span>대국 시작</span>
          </button>
        </div>
      </section>
    `;

    document.getElementById('pr-play-resume-btn')?.addEventListener('click', () => {
      void this.resumeSavedMatch();
    });
    document.getElementById('pr-play-resume-clear')?.addEventListener('click', async () => {
      this.savedCheckpoint = null;
      await clearLiveMatchCheckpoint();
      this.render();
    });
    document.getElementById('pr-play-reset-prefs')?.addEventListener('click', () => {
      this.resetLobbyPrefs();
    });
    document.getElementById('pr-play-v4-goto-models')?.addEventListener('click', () => {
      this.cb.onGoToModels();
    });
    document.getElementById('pr-play-v4-dismiss')?.addEventListener('click', () => {
      try {
        localStorage.setItem('pr_prism_v4_tip_dismissed_v1', '1');
      } catch {
        // ignore
      }
      document.getElementById('pr-play-v4-guide')?.remove();
    });

    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.mode = b.dataset.playMode as GameMode;
        if (this.mode === '3p' && this.humanSeatChoice === 'north') {
          this.humanSeatChoice = 'random';
        }
        this.syncPoolDefaults();
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-len]').forEach((b) =>
      b.addEventListener('click', () => {
        this.matchLength = b.dataset.playLen as MatchLength;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    document.getElementById('pr-play-west-ext')?.addEventListener('change', (e) => {
      this.allowWestExtension = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hseat]').forEach((b) =>
      b.addEventListener('click', () => {
        this.humanSeatChoice = b.dataset.playHseat as HumanSeatChoice;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pace]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiPace = b.dataset.playPace as AiPaceMode;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-assign]').forEach((b) =>
      b.addEventListener('click', () => {
        this.assignMode = b.dataset.playAssign as 'random' | 'custom';
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    document.getElementById('pr-play-hide-opp')?.addEventListener('change', (e) => {
      this.hideOpponentNames = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-exclude-miai-random')?.addEventListener('change', (e) => {
      this.excludeMiaiInRandom = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
      this.render();
    });

    const fillAllSlots = (keys: [string, string, string]) => {
      if (this.assignMode === 'random') {
        this.randomBotKeys = [keys[0], keys[1], keys[2]];
      } else {
        this.customSeatKeys = { kamicha: keys[0], toimen: keys[1], shimocha: keys[2] };
      }
      this.saveLobbyPrefs();
      this.render();
    };
    document.getElementById('pr-play-fill-no-miai-random')?.addEventListener('click', () => {
      this.excludeMiaiInRandom = true;
      fillAllSlots(['random', 'random', 'random']);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-fill-all]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.playFillAll || 'random';
        if (k === 'random' && hasLightAndMiai) {
          this.excludeMiaiInRandom = false;
        }
        fillAllSlots([k, k, k]);
      }),
    );
    document.getElementById('pr-play-bots-shuffle')?.addEventListener('click', () => {
      const used = new Set<string>();
      const picks: [string, string, string] = [
        this.pickDistinctRandom(opts, used).key,
        this.pickDistinctRandom(opts, used).key,
        this.pickDistinctRandom(opts, used).key,
      ];
      fillAllSlots(picks);
    });
    document.getElementById('pr-play-fill-miai-mix')?.addEventListener('click', () => {
      if (!miaiOpts.length) return;
      const a = miaiOpts.find((o) => o.bot === 'A') ?? miaiOpts[0];
      const b = miaiOpts.find((o) => o.bot === 'B') ?? miaiOpts[1 % miaiOpts.length];
      const c = miaiOpts.find((o) => o.bot === 'C') ?? miaiOpts[2 % miaiOpts.length];
      fillAllSlots([a.key, b.key, c.key]);
    });
    document.getElementById('pr-play-fill-multi-engine')?.addEventListener('click', () => {
      const miaiPick = this.excludeMiaiInRandom ? undefined : (miaiOpts.find((o) => o.bot === 'B') ?? miaiOpts[0]);
      const prismOptsAll = opts.filter((o) => o.model.engine === 'prism');
      const pxrPick = opts.find((o) => o.model.engine === 'pxr');
      const pool = [miaiPick, prismOptsAll[0], pxrPick, prismOptsAll[1]].filter((x): x is LiveAiOption => Boolean(x));
      if (!pool.length) return;
      fillAllSlots([
        pool[0 % pool.length].key,
        pool[1 % pool.length].key,
        pool[2 % pool.length].key,
      ]);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-bot-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.playBotPick);
        const key = b.dataset.playKey || 'random';
        if (idx >= 0 && idx < 3) {
          this.randomBotKeys[idx] = key;
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-seat-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        const rel = b.dataset.playSeatPick as 'shimocha' | 'toimen' | 'kamicha';
        const key = b.dataset.playKey || 'random';
        if (rel) {
          this.customSeatKeys[rel] = key;
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-coach-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        this.coachModelKey = b.dataset.playCoachPick || 'auto';
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-coach-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.liveCoachMode = b.dataset.playCoachMode as LiveCoachMode;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-blunder-pct]').forEach((b) =>
      b.addEventListener('click', () => {
        this.blunderThresholdPct = Number(b.dataset.playBlunderPct) as 1 | 3 | 5 | 10;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-discard-ctrl]').forEach((b) =>
      b.addEventListener('click', () => {
        this.discardControl = b.dataset.playDiscardCtrl as DiscardControlMode;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-visual-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.visualMode = b.dataset.playVisualMode as PlayVisualMode;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mat-theme]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playMatTheme as TableMatThemeId;
        if (id && id in TABLE_MAT_THEMES) {
          this.tableMatTheme = id;
          this.customMatColor = '';
          this.setUseCustomMatImage(false);
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-mat-color]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customMatColor = inp.value;
        this.setUseCustomMatImage(false);
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pick-mat-img]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playPickMatImg || '';
        const found = this.customMatLibrary.find((x) => x.id === id) || null;
        if (!found) return;
        this.applyCustomMatLibraryItem(found);
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-manage-mat-img]').forEach((b) =>
      b.addEventListener('click', () => {
        void openCustomMatLibraryModal({
          activeId: this.useCustomMatImage ? this.activeCustomMatId : '',
          onLibraryChange: (allItems) => {
            this.customMatLibrary = allItems;
            if (this.container) this.render();
          },
          onSelect: (item, allItems) => {
            this.customMatLibrary = allItems;
            this.applyCustomMatLibraryItem(item);
            if (this.container) this.render();
          },
        });
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-mat-img]').forEach((inp) =>
      inp.addEventListener('change', async () => {
        const f = inp.files?.[0];
        if (!f) return;
        try {
          const url = await openMatImageCropperModal(f);
          if (!url) return;
          const avg = await extractImageDominantColor(url);
          const baseName = f.name.replace(/\.[^.]+$/, '').trim() || '내 탁자 이미지';
          const added = await addCustomMatImage({ name: baseName, dataUrl: url, avgColor: avg });
          this.customMatLibrary = await listCustomMatImages();
          this.applyCustomMatLibraryItem(added);
          this.render();
        } catch {
          this.cb.showToast('탁자 이미지를 불러오지 못했습니다.');
        } finally {
          inp.value = '';
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-surround-auto]').forEach((b) =>
      b.addEventListener('click', () => {
        this.customSurroundColor = '';
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-surround-color]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customSurroundColor = inp.value;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-tile-back]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playTileBack as TileBackThemeId;
        if (id && id in TILE_BACK_THEMES) {
          this.tileBackTheme = id;
          this.customTileBackColor = '';
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-tile-back]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customTileBackColor = inp.value;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-reset-colors]').forEach((b) =>
      b.addEventListener('click', () => {
        this.resetColorPrefs();
      }),
    );
    document.getElementById('pr-play-tilt3d')?.addEventListener('change', (e) => {
      this.tilt3d = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-assist-hl')?.addEventListener('change', (e) => {
      this.assistHighlight = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-danger-bar')?.addEventListener('change', (e) => {
      this.showDangerBar = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-tsumogiri')?.addEventListener('change', (e) => {
      this.showTsumogiri = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-rc-quick')?.addEventListener('change', (e) => {
      this.rightClickQuickAction = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-dt-quick')?.addEventListener('change', (e) => {
      this.doubleTapQuickAction = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    this.bindAudioMixerEvents();
    document.getElementById('pr-play-goto-models')?.addEventListener('click', () => {
      this.cb.onGoToModels();
    });
    const onStartLobbyMatch = () => {
      void this.startMatch();
    };
    document.getElementById('pr-play-start-btn')?.addEventListener('click', onStartLobbyMatch);
    document.getElementById('pr-play-start-btn-top')?.addEventListener('click', onStartLobbyMatch);
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hist-view]').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.dataset.playHistView;
        if (!id || !this.cb.onOpenRawPaipuViewer) return;
        const rec = await loadLiveMatchRecord(id);
        if (!rec) {
          this.cb.showToast('대국 기록을 불러올 수 없습니다.');
          return;
        }
        const paipu = decodeLiveMatchToParsedPaipu(rec);
        this.cb.onOpenRawPaipuViewer(paipu, rec.human_seat);
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hist-review]').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.dataset.playHistReview;
        if (!id) return;
        const rec = await loadLiveMatchRecord(id);
        if (!rec) {
          this.cb.showToast('대국 기록을 불러올 수 없습니다.');
          return;
        }
        const paipu = decodeLiveMatchToParsedPaipu(rec);
        this.cb.onOpenPaipuForReview(paipu, rec.human_seat);
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hist-jsonl]').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.dataset.playHistJsonl;
        if (!id) return;
        const rec = await loadLiveMatchRecord(id);
        if (!rec) {
          this.cb.showToast('대국 기록을 불러올 수 없습니다.');
          return;
        }
        const jsonl = decodeLiveMatchToJsonl(rec);
        const filename = `${rec.id}.jsonl`;
        const res = await saveTextDownloadFile(filename, jsonl);
        if (res.ok) {
          this.cb.showToast(
            res.via === 'web'
              ? `JSONL 저장 시작: ${filename}`
              : `JSONL 저장 완료: ${res.location || filename}`,
          );
        } else {
          this.cb.showToast(`JSONL 저장 실패: ${res.error || '알 수 없는 오류'}`);
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hist-del]').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.dataset.playHistDel;
        if (!id) return;
        await deleteLiveMatchRecord(id);
        await this.refreshSavedMatches();
      }),
    );

    // Preserve horizontal scroll & ensure active model chip (e.g. Epsilon Prism at far right) stays in view
    this.container.querySelectorAll<HTMLElement>('.pr-play-mchip-wrap').forEach((wrap) => {
      const row = wrap.querySelector<HTMLElement>('.pr-play-mchip-row');
      if (!row) return;
      const sync = () => {
        const maxScroll = row.scrollWidth - row.clientWidth;
        const canScroll = maxScroll > 3;
        wrap.classList.toggle('is-fade-left', canScroll && row.scrollLeft > 4);
        wrap.classList.toggle('is-fade-right', canScroll && row.scrollLeft < maxScroll - 4);
      };
      const alignActiveChip = () => {
        const id = row.dataset.mchipRow;
        const prevLeft = id && prevRowScrolls.has(id) ? prevRowScrolls.get(id)! : 0;
        if (prevLeft > 0) {
          row.scrollLeft = prevLeft;
        }
        const activeChip = row.querySelector<HTMLElement>('.pr-play-mchip.is-active');
        if (activeChip && row.scrollWidth > row.clientWidth + 2) {
          const rowRect = row.getBoundingClientRect();
          const chipRect = activeChip.getBoundingClientRect();
          const chipLeftInRow = chipRect.left - rowRect.left + row.scrollLeft;
          const targetScroll = computeChipScrollLeft(
            row.scrollLeft,
            row.clientWidth,
            row.scrollWidth,
            chipLeftInRow,
            chipRect.width,
          );
          if (Math.abs(targetScroll - row.scrollLeft) > 1) {
            row.scrollLeft = targetScroll;
          }
        }
        sync();
      };
      row.addEventListener('scroll', sync, { passive: true });
      alignActiveChip();
      window.requestAnimationFrame(alignActiveChip);
    });
  }

  private renderMeldsViewerHtml(
    melds: LiveMeld[],
    ownerSeat: number,
    players: 3 | 4,
    size: 'opp' | 'ml' | 'sm',
    doraKinds: Set<number>,
    hiKind: number,
  ): string {
    if (!melds.length) return '';
    return melds
      .map((m) =>
        renderMeldBlockHtml(m, ownerSeat, players, size, {
          assistHighlight: this.assistHighlight,
          doraKinds,
          hiKind,
        }),
      )
      .join('');
  }

  private renderRiverViewerHtml(
    seat: number,
    isLatestActor: boolean,
    doraKinds: Set<number>,
    hiKind: number,
    callGlowKind: '' | 'call' | 'ron' = '',
  ): string {
    const g = this.game!;
    const river = g.rivers[seat].filter((r) => !r.called);
    const rows: typeof river[] = [[], [], []];
    for (let i = 0; i < river.length; i++) {
      const rIdx = i < 6 ? 0 : i < 12 ? 1 : 2;
      rows[rIdx].push(river[i]);
    }
    const total = river.length;
    return `<div class="rv-river-box">${rows
      .map((row, rIdx) => {
        const longCls = row.length >= 9 ? ' is-xlong-row' : row.length >= 7 ? ' is-long-row' : '';
        const items = row
          .map((r, cIdx) => {
            const flatIdx = rIdx === 0 ? cIdx : rIdx === 1 ? 6 + cIdx : 12 + cIdx;
            const isLast = isLatestActor && flatIdx === total - 1;
            const hideFor2dFlight =
              isLast &&
              !this.tilt3d &&
              ((this.pendingFlight && this.pendingFlight.seat === seat) ||
                (this.active2dFlight &&
                  this.active2dFlight.seat === seat &&
                  performance.now() < this.active2dFlight.expiresAt));
            const k = tileKind(r.tile);
            const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(r.tile));
            const isSame = this.assistHighlight && hiKind >= 0 && k === hiKind;
            const cls = [
              r.riichi ? 'is-riichi' : '',
              this.showTsumogiri && r.tsumogiri ? 'is-tsumogiri' : '',
              isLast ? 'is-last' : '',
              hideFor2dFlight ? 'is-flight-landing' : '',
              isLast && callGlowKind ? 'is-call-target-glow' : '',
              isLast && callGlowKind === 'ron' ? 'is-call-ron' : '',
              isDora ? 'is-dora-glow' : '',
              isSame ? 'is-play-same-hi' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return renderViewerTile(
              r.tile,
              'rv',
              cls,
              ` data-tile-kind="${k}" data-river-seat="${seat}"${isLast ? ' data-river-last="1"' : ''}`,
            );
          })
          .join('');
        return `<div class="rv-river-row${longCls}">${items}</div>`;
      })
      .join('')}</div>`;
  }

  private renderTable(): void {
    if (!this.container || !this.game) return;
    const g = this.game;
    const h = this.humanSeat;
    const pnum = g.players;
    const seatSlots: Array<{ s: number; deg: number; isSelf: boolean }> =
      pnum === 3
        ? [
            { s: h, deg: 0, isSelf: true },
            { s: (h + 1) % 3, deg: -90, isSelf: false },
            { s: (h + 2) % 3, deg: 90, isSelf: false },
          ]
        : [
            { s: h, deg: 0, isSelf: true },
            { s: (h + 1) % 4, deg: -90, isSelf: false },
            { s: (h + 2) % 4, deg: 180, isSelf: false },
            { s: (h + 3) % 4, deg: 90, isSelf: false },
          ];

    // Track the most recent discard (unclaimed river tile) for river highlight
    let latestDiscardActor = -1;
    let latestDiscardUnclaimed = false;
    for (let i = g.roundEvents.length - 1; i >= 0; i--) {
      const ev = g.roundEvents[i];
      if (!ev) continue;
      if (ev.type === 'dahai' && typeof ev.pai === 'string') {
        const actSeat = Number(ev.actor ?? -1);
        const rvArr = g.rivers[actSeat] || [];
        const lastRv = rvArr[rvArr.length - 1];
        latestDiscardActor = actSeat;
        latestDiscardUnclaimed = Boolean(lastRv && !lastRv.called);
        break;
      }
      if (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') {
        break;
      }
    }
    if (g.reactionTrigger?.kind === 'dahai') {
      latestDiscardActor = g.reactionTrigger.actor;
      latestDiscardUnclaimed = true;
    }
    const seatLabel = (s: number) => {
      const cfg = g.seatConfigs[s];
      if (cfg.isHuman) return cfg.name;
      return this.hideOpponentNames ? `AI ${s + 1}` : cfg.modelLabel || cfg.name;
    };
    const seatShortAiAbbr = (s: number) => {
      if (this.hideOpponentNames) return `A${s + 1}`;
      const mv = String(g.seatConfigs[s]?.modelVersion || '').trim();
      const raw = String(g.seatConfigs[s]?.modelLabel || g.seatConfigs[s]?.name || '').trim();
      const low = (mv || raw).toLowerCase();
      if (low.includes('prism')) return formatPrismLabel(mv || raw, 'compact', g.mode);
      if (low.includes('pxr')) return 'Px';
      if (low.includes('miai')) {
        if (/\ba\b|-a$/i.test(raw) || raw.includes('1위')) return 'MA';
        if (/\bb\b|-b$/i.test(raw) || raw.includes('균형')) return 'MB';
        if (/\bc\b|-c$/i.test(raw) || raw.includes('라스')) return 'MC';
        if (/\bh\b|-h$/i.test(raw) || raw.includes('인간')) return 'MH';
        return 'Mi';
      }
      return raw.slice(0, 3) || `A${s + 1}`;
    };

    const doraKinds = this.assistHighlight ? g.getDoraKinds() : new Set<number>();
    const rawHandFull = g.hands[h];
    const pendingHideDraw =
      this.hidePendingHumanDraw &&
      g.phase === 'own_turn' &&
      g.currentActor === h &&
      !g.afterCall &&
      Boolean(g.drawnTile[h]);
    const rawHand = (() => {
      if (!pendingHideDraw || !g.drawnTile[h]) return rawHandFull;
      const idx = rawHandFull.lastIndexOf(g.drawnTile[h]!);
      if (idx < 0) return rawHandFull;
      return [...rawHandFull.slice(0, idx), ...rawHandFull.slice(idx + 1)];
    })();
    const humanLegal = pendingHideDraw || this.autoActingHuman ? [] : g.getLegalActions(h);
    const isHumanOwnTurn = !pendingHideDraw && !this.autoActingHuman && g.phase === 'own_turn' && g.currentActor === h;
    const isHumanReact =
      !pendingHideDraw &&
      !this.tedashiGap &&
      this.thinkingSeat === null &&
      g.phase === 'reaction' &&
      humanLegal.length > 0;
    const waitAnalysisMap = isHumanOwnTurn
      ? g.getDiscardWaitAnalysis(h, this.riichiSelectMode)
      : new Map<string, HandWaitAnalysis>();
    const currentWaitAnalysis = !isHumanOwnTurn ? g.getCurrentWaitAnalysis(h) : null;
    const riichiTiles = new Set(humanLegal.filter((a) => a.kind === 'riichi').map((a) => a.tile!));
    const discardTiles = new Set(humanLegal.filter((a) => a.kind === 'discard').map((a) => a.tile!));

    const drawn = pendingHideDraw || g.afterCall ? null : g.drawnTile[h];
    const curRoundKey = `${g.roundNo}:${g.honba}:${g.completedRoundsEvents.length}`;
    let hand: string[];
    let drawnIdx = -1;
    if (this.autoSort) {
      hand = rawHand;
      if (drawn !== null && isHumanOwnTurn) {
        drawnIdx = hand.lastIndexOf(drawn);
      }
    } else {
      if (this.manualOrderRoundKey !== curRoundKey) {
        this.manualOrderRoundKey = curRoundKey;
        this.manualHandOrder = [];
      }
      const rec = reconcileManualHandOrder(
        this.manualHandOrder,
        rawHand,
        isHumanOwnTurn ? drawn : null,
      );
      this.manualHandOrder = rec.concealedOrder;
      hand = rec.displayHand;
      drawnIdx = rec.drawnIdx;
    }

    const activeTileHint =
      this.hoveredTile ?? (this.selectedHandIdx !== null ? hand[this.selectedHandIdx] ?? null : null);
    const hiKind = this.assistHighlight && activeTileHint ? tileKind(activeTileHint) : -1;

    // Build pinwheel seat groups (skipped completely in 3D mode where `.rv-board` is display:none!)
    const callGlowKind: '' | 'call' | 'ron' = isHumanReact
      ? (humanLegal.some((a) => a.kind === 'ron') ? 'ron' : 'call')
      : '';
    const seatGroupsHtml = this.tilt3d
      ? ''
      : seatSlots
      .map(({ s, deg, isSelf }) => {
        const riverHtml = this.renderRiverViewerHtml(
          s,
          latestDiscardUnclaimed && latestDiscardActor === s,
          doraKinds,
          hiKind,
          latestDiscardUnclaimed && latestDiscardActor === s ? callGlowKind : '',
        );
        const kitaCnt = g.kitaCount[s] || 0;
        const visRiverLen = g.rivers[s].filter((r) => !r.called).length;
        const kitaHtml =
          kitaCnt > 0
            ? this.tilt3d
              ? `<span class="rv-kita-meld is-seat-pocket is-3d-kita${isSelf ? ' is-self-pocket' : ''}${visRiverLen > 18 ? ' is-row3-overflow' : ''}" title="北×${kitaCnt}">${Array.from({ length: Math.min(4, kitaCnt) }, () => renderViewerTile('N', 'opp')).join('')}</span>`
              : `<span class="rv-kita-meld is-seat-pocket${isSelf ? ' is-self-pocket' : ''}${visRiverLen > 18 ? ' is-row3-overflow' : ''}" title="北×${kitaCnt}">${renderViewerTile('N', 'opp')}<span class="rv-kita-mul">×<b>${kitaCnt}</b></span></span>`
            : '';
        let oppLineHtml = '';
        let self3dFloorHtml = '';
        const revealOpenCls =
          this.roundRevealStage === 'hora_reveal' || this.roundRevealStage === 'ryukyoku_reveal'
            ? 'is-reveal-open'
            : '';
        if (isSelf && this.tilt3d) {
          const selfWinEntry =
            (g.phase === 'round_end' || g.phase === 'match_end')
              ? g.lastSettlement?.winners?.find((w) => w.seat === h)
              : undefined;
          const selfTpReveal =
            (g.phase === 'round_end' || g.phase === 'match_end') &&
            this.roundRevealStage !== 'none' &&
            g.lastSettlement?.kind === 'ryukyoku' &&
            Boolean(g.lastSettlement?.tenpaiSeats?.includes(h));
          const selfMList = g.melds[h] || [];
          const self3dMeldsHtml = selfMList.length
            ? `<div class="rv-opp-melds rv-self-3d-melds">${this.renderMeldsViewerHtml(selfMList, h, pnum, 'opp', doraKinds, hiKind)}</div>`
            : '';
          let self3dConcHtml = '';
          if (selfWinEntry) {
            const h13 = selfWinEntry.hand13.map((t) => renderViewerTile(t, 'opp', revealOpenCls)).join('');
            const dropCls =
              selfWinEntry.isTsumo && this.roundRevealStage === 'hora_reveal'
                ? 'pr-play-win-drop-tile is-opp is-dropping'
                : 'pr-play-win-drop-tile is-opp';
            const wt = selfWinEntry.isTsumo
              ? `<span class="${dropCls}" data-win-drop-seat="${h}">${renderViewerTile(selfWinEntry.winTile, 'opp', `is-win-highlight ${revealOpenCls}`.trim())}</span>`
              : '';
            self3dConcHtml = `<div class="rv-opp-conc rv-self-3d-conc">${h13}${wt}</div>`;
          } else if (selfTpReveal) {
            const hOpen = (g.hands[h] || []).map((t) => renderViewerTile(t, 'opp', revealOpenCls)).join('');
            self3dConcHtml = `<div class="rv-opp-conc rv-self-3d-conc">${hOpen}</div>`;
          }
          if (self3dConcHtml || self3dMeldsHtml) {
            self3dFloorHtml = `<div class="rv-self-3d-floor${selfMList.length ? '' : ' is-no-melds'}">${self3dConcHtml}${self3dMeldsHtml}</div>`;
          }
        }
        if (!isSelf) {
          const oppTiles = g.hands[s] || [];
          const winnerEntry =
            (g.phase === 'round_end' || g.phase === 'match_end')
              ? g.lastSettlement?.winners?.find((w) => w.seat === s)
              : undefined;
          const isTenpaiSeat =
            (g.phase === 'round_end' || g.phase === 'match_end') &&
            this.roundRevealStage !== 'none' &&
            Boolean(g.lastSettlement?.tenpaiSeats?.includes(s));
          const revealOppHand = Boolean(winnerEntry || isTenpaiSeat);
          const oppGapActive =
            this.tedashiGap && this.tedashiGap.seat === s && !revealOppHand
              ? this.tedashiGap
              : null;

          let concHtml = '';
          let visualOppCount = oppTiles.length;
          let hasOppDrawn = g.currentActor === s && oppTiles.length > 0;

          if (winnerEntry) {
            // Open winner's 13-tile hand face-up + drop winning tile from top onto the right!
            const hand13Html = winnerEntry.hand13
              .map((t, ti) =>
                renderViewerTile(
                  t,
                  'opp',
                  revealOpenCls,
                  ` data-opp-seat="${s}" data-opp-idx="${ti}"`,
                ),
              )
              .join('');
            const winDropCls =
              winnerEntry.isTsumo && this.roundRevealStage === 'hora_reveal'
                ? 'pr-play-win-drop-tile is-opp is-dropping'
                : 'pr-play-win-drop-tile is-opp';
            const winDropHtml = winnerEntry.isTsumo
              ? `<span class="${winDropCls}" data-win-drop-seat="${s}">${renderViewerTile(winnerEntry.winTile, 'opp', `is-win-highlight ${revealOpenCls}`.trim())}</span>`
              : '';
            concHtml = `${hand13Html}${winDropHtml}`;
            visualOppCount = winnerEntry.hand13.length + (winnerEntry.isTsumo ? 1 : 0);
            hasOppDrawn = winnerEntry.isTsumo;
          } else if (oppGapActive) {
            // Render visible tedashi gap at random slot while the drawn tile still waits on the right
            const totalBefore = Math.max(oppTiles.length + 1, oppGapActive.oppCountBefore ?? oppTiles.length + 1);
            const gIdx = Math.max(0, Math.min(totalBefore - 2, oppGapActive.gapIdx));
            const parts: string[] = [];
            let keyCursor = 0;
            for (let slot = 0; slot < totalBefore; slot++) {
              if (slot === gIdx) {
                parts.push('<span class="pr-play-hand-gap is-opp" aria-hidden="true"></span>');
              } else {
                const isDrawnSlot = slot === totalBefore - 1;
                const keyId = isDrawnSlot ? `drawn` : `c${keyCursor}`;
                parts.push(
                  renderViewerTile(
                    'back',
                    'opp',
                    isDrawnSlot ? 'is-opp-drawn' : '',
                    ` data-opp-seat="${s}" data-opp-idx="${slot}" data-opp-key="${keyId}"`,
                  ),
                );
                if (!isDrawnSlot) keyCursor++;
              }
            }
            concHtml = parts.join('');
            visualOppCount = totalBefore;
            hasOppDrawn = true;
          } else {
            // Normal concealed or tenpai-revealed hand (tag last tile with 'drawn' key for smooth FLIP entry)
            concHtml = oppTiles
              .map((t, ti) => {
                const isLastIdx = ti === oppTiles.length - 1;
                const keyId =
                  !revealOppHand && g.currentActor !== s && isLastIdx ? 'drawn' : `c${ti}`;
                const extraCls = [
                  g.currentActor === s && isLastIdx ? 'is-opp-drawn' : '',
                  revealOppHand ? revealOpenCls : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return renderViewerTile(
                  revealOppHand ? t : 'back',
                  'opp',
                  extraCls,
                  ` data-opp-seat="${s}" data-opp-idx="${ti}" data-opp-key="${keyId}"`,
                );
              })
              .join('');
          }

          const mList = g.melds[s] || [];
          const meldsHtml = this.renderMeldsViewerHtml(mList, s, pnum, 'opp', doraKinds, hiKind);
          oppLineHtml = `
            <div class="rv-opp-hand-row${mList.length ? '' : ' is-no-melds'}">
              <div class="rv-opp-conc">${concHtml}</div>
              ${meldsHtml ? `<div class="rv-opp-melds">${meldsHtml}</div>` : ''}
            </div>
          `;
        }
        const seatDir = isSelf ? 'bottom' : deg === -90 ? 'right' : deg === 180 ? 'top' : 'left';
        return `
          <div class="rv-seat-group" data-seat-dir="${seatDir}" style="transform: rotate(${deg}deg);">
            ${riverHtml}
            ${kitaHtml}
            ${oppLineHtml}
            ${self3dFloorHtml}
          </div>
        `;
      })
      .join('');

    const livePlayerName = this.cb.getPlayerName() || g.seatConfigs[h]?.name || '나';
    if (g.seatConfigs[h]?.isHuman) {
      g.seatConfigs[h].name = livePlayerName;
    }

    // Upright, always-readable seat nameplates positioned cleanly on the 700x610 board (skipped in 3D mode)
    const seatPlatesHtml = this.tilt3d
      ? ''
      : seatSlots
      .map(({ s, deg, isSelf }) => {
        const posCls = isSelf
          ? 'is-bottom'
          : deg === 180
            ? 'is-top'
            : deg === 90
              ? 'is-left'
              : 'is-right';
        const roleTxt = isSelf
          ? `${livePlayerName} (${COMPASS_WIND[(s - g.oya + pnum) % pnum] ?? '東'})`
          : deg === 180
            ? '대면'
            : deg === 90
              ? '상가'
              : '하가';
        const subTxt = isSelf ? (s === g.oya ? '오야' : '') : seatLabel(s);
        const thinking = this.thinkingSeat === s;
        return `
          <div class="pr-play-plate ${posCls}${thinking ? ' is-thinking' : ''}${g.riichi[s] ? ' is-riichi' : ''}">
            <span>${esc(roleTxt)}</span>
            ${subTxt ? `<b class="${isSelf ? 'is-oya-tag' : 'is-ai-tag'}">${esc(subTxt)}${thinking ? '…' : ''}</b>` : ''}
          </div>
        `;
      })
      .join('');

    // Compass edges around center box (exact .rv-edge markup from review viewer! Skipped in 3D mode)
    const compassEdgesHtml = this.tilt3d
      ? ''
      : seatSlots
      .map(({ s, deg, isSelf }) => {
        const relWind = (s - g.oya + pnum) % pnum;
        const isDealer = relWind === 0;
        const wTxt = COMPASS_WIND[relWind] ?? '東';
        const isActiveTurn = g.currentActor === s && g.phase === 'own_turn';
        const scoreHtml = isSelf
          ? `<span class="rv-sc">${g.scores[s].toLocaleString()}</span>`
          : (() => {
              const diff = g.scores[s] - g.scores[h];
              const diffCls = diff > 0 ? ' is-diff-pos' : diff < 0 ? ' is-diff-neg' : ' is-diff-zero';
              return `<span class="rv-sc has-diff"><span class="rv-sc-abs">${g.scores[s].toLocaleString()}</span><span class="rv-sc-diff${diffCls}">${fmtScoreDiff(diff)}</span></span>`;
            })();
        const isTossingStick = this.riichiTossSeat === s && performance.now() - this.riichiTossAt < 340;
        return `
          <div class="rv-edge" style="transform: rotate(${deg}deg);">
            ${isActiveTurn ? '<div class="rv-edge-turn"></div>' : ''}
            ${g.riichi[s] ? `<div class="rv-edge-riichi${isTossingStick ? ' is-tossing' : ''}" title="리치"></div>` : ''}
            <div class="rv-edge-bar">
              <span class="rv-wind${isDealer ? ' dealer' : ''}">${wTxt}</span>
              ${scoreHtml}
            </div>
          </div>
        `;
      })
      .join('');

    // 5-slot Dora indicator row (도라표시패, skipped in 3D mode)
    const doraSlots: string[] = [];
    if (!this.tilt3d) {
      for (let i = 0; i < 5; i++) {
        const code = i < g.doraIndicators.length ? g.doraIndicators[i] : 'back';
        const dk = code === 'back' ? -1 : tileKind(code);
        const isSameDora = this.assistHighlight && hiKind >= 0 && dk === hiKind;
        doraSlots.push(
          renderViewerTile(
            code,
            'dora',
            isSameDora ? 'is-play-same-hi' : '',
            dk >= 0 ? ` data-tile-kind="${dk}"` : '',
            code === 'back' ? undefined : doraIndicatorTitle(code, g.mode),
          ),
        );
      }
    }

    // Live Coach probability map per tile (for "항상 표시" mode)
    const { probByTile: liveProbByTile, bestTile: liveBestTile } =
      this.liveCoachMode === 'always'
        ? buildHandTileProbMap(this.currentCoachEval?.candidates, this.riichiSelectMode)
        : { probByTile: new Map<string, number>(), bestTile: '' };
    const handDealInMap = this.showDangerBar ? this.currentCoachEval?.handDealIn : undefined;
    const oppDangerFallback = this.showDangerBar ? this.currentCoachEval?.oppDanger : undefined;
    const lookupTileDealIn = (tile: string): number | null => {
      if (!this.showDangerBar) return null;
      const direct = handDealInMap?.[tile] ?? handDealInMap?.[tile.replace('r', '')];
      if (direct != null && Number.isFinite(direct)) return Math.max(0, Math.min(1, direct));
      const arr = oppDangerFallback?.[tile] ?? oppDangerFallback?.[tile.replace('r', '')];
      if (!arr || !arr.length) return null;
      let safe = 1;
      for (const v of arr) safe *= 1 - Math.max(0, Math.min(1, v));
      return Math.max(0, Math.min(1, 1 - safe));
    };
    const dealInToneCls = (p: number): string => {
      if (p > 0.75) return 'is-lethal';
      if (p > 0.5) return 'is-critical';
      if (p > 0.25) return 'is-extreme';
      if (p >= 0.1) return 'is-high';
      if (p >= 0.04) return 'is-mid';
      return 'is-low';
    };
    const fmtUnderDealInPct = (p: number): string => {
      const v = Math.max(0, Math.min(1, p)) * 100;
      if (v < 0.05) return '0%';
      if (v >= 10) return `${Math.round(v)}%`;
      return `${v.toFixed(1)}%`;
    };
    const renderUnderDealInHtml = (diVal: number | null): string => {
      if (diVal == null) return '<span class="rv-di-under is-empty"></span>';
      const diTone = dealInToneCls(diVal);
      let tracksHtml = '';
      if (diVal <= 0.25) {
        const w1 = diVal <= 0.0005 ? 0 : Math.min(100, Math.max(4, (diVal / 0.25) * 100));
        tracksHtml = `<span class="rv-di-track"><span class="rv-di-fill ${diTone}" style="width:${w1.toFixed(1)}%"></span></span>`;
      } else if (diVal <= 0.5) {
        const w2 = Math.min(100, Math.max(6, ((diVal - 0.25) / 0.25) * 100));
        tracksHtml =
          `<span class="rv-di-track"><span class="rv-di-fill is-high" style="width:100%"></span></span>` +
          `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:${w2.toFixed(1)}%"></span></span>`;
      } else if (diVal <= 0.75) {
        const w3 = Math.min(100, Math.max(6, ((diVal - 0.5) / 0.25) * 100));
        const edge3 = w3 < 99.5 ? ' is-edge' : '';
        tracksHtml =
          `<span class="rv-di-track is-base-red"><span class="rv-di-fill is-critical${edge3}" style="width:${w3.toFixed(1)}%"></span></span>` +
          `<span class="rv-di-track is-second"><span class="rv-di-fill is-extreme" style="width:100%"></span></span>`;
      } else {
        const w4 = Math.min(100, Math.max(6, ((diVal - 0.75) / 0.25) * 100));
        const edge4 = w4 < 99.5 ? ' is-edge' : '';
        tracksHtml =
          `<span class="rv-di-track"><span class="rv-di-fill is-critical" style="width:100%"></span></span>` +
          `<span class="rv-di-track is-second is-base-crimson"><span class="rv-di-fill is-lethal${edge4}" style="width:${w4.toFixed(1)}%"></span></span>`;
      }
      const diPctTxt = fmtUnderDealInPct(diVal);
      return `<span class="rv-di-under ${diTone}" title="방총률 ${esc(diPctTxt)}"><span class="rv-di-tracks">${tracksHtml}</span><span class="rv-di-pct">${esc(diPctTxt)}</span></span>`;
    };
    const hasAnyHandDealIn = this.showDangerBar && isHumanOwnTurn;

    // Animate newly drawn tile once per fresh draw (top -> bottom slide reveal)
    const curDrawEventIdx = (() => {
      for (let ei = g.roundEvents.length - 1; ei >= 0; ei--) {
        const e = g.roundEvents[ei];
        if (e.type === 'tsumo' && Number(e.actor ?? -1) === h) return ei;
        if (e.type === 'dahai' && Number(e.actor ?? -1) === h) break;
      }
      return -1;
    })();
    const drawKey =
      !pendingHideDraw && drawnIdx >= 0 && curDrawEventIdx >= 0
        ? `${g.roundNo}:${g.honba}:${g.completedRoundsEvents.length}:${curDrawEventIdx}`
        : '';
    const shouldAnimateDraw = Boolean(drawKey && drawKey !== this.lastDrawnAnimKey);
    if (shouldAnimateDraw) {
      this.lastDrawnAnimKey = drawKey;
      this.lastDrawnAnimStartedAt = performance.now();
    }

    // Self hand tiles inside `.rv-self-bar` (supports tedashi gap, FLIP keys, and Hora win-tile top drop!)
    const inRiichiLock = g.riichi[h];
    const selfWinnerEntry =
      (g.phase === 'round_end' || g.phase === 'match_end')
        ? g.lastSettlement?.winners?.find((w) => w.seat === h)
        : undefined;
    const selfGapActive =
      this.tedashiGap && this.tedashiGap.seat === h && this.tedashiGap.selfDisplayTiles
        ? this.tedashiGap
        : null;

    let handHtml = '';
    const use3dTileImg = true;
    const idleProbSpacer =
      this.liveCoachMode === 'always' ? '<span class="pr-play-prob-bar is-idle" aria-hidden="true"></span>' : '';
    if (selfWinnerEntry) {
      const selfRevealCls = this.roundRevealStage === 'hora_reveal' ? 'is-reveal-open' : '';
      const baseHtml = selfWinnerEntry.hand13
        .map((t) => `<span class="pr-play-hand-btn${selfRevealCls ? ` ${selfRevealCls}` : ''}">${idleProbSpacer}${renderViewerTile(t, 'hd', selfRevealCls, '', undefined, use3dTileImg)}</span>`)
        .join('');
      const dropCls =
        selfWinnerEntry.isTsumo && this.roundRevealStage === 'hora_reveal'
          ? 'pr-play-win-drop-tile is-self is-dropping'
          : 'pr-play-win-drop-tile is-self';
      const selfWinTileHtml = selfWinnerEntry.isTsumo
        ? `<span class="${dropCls}" data-win-drop-seat="${h}">${idleProbSpacer}${renderViewerTile(selfWinnerEntry.winTile, 'hd', 'is-win-highlight', '', undefined, use3dTileImg)}</span>`
        : '';
      handHtml = `${baseHtml}${selfWinTileHtml}`;
    } else if (selfGapActive && selfGapActive.selfDisplayTiles) {
      const occMap = new Map<string, number>();
      handHtml = selfGapActive.selfDisplayTiles
        .map((t, idx) => {
          if (t === null) {
            return '<span class="pr-play-hand-gap is-self" aria-hidden="true"></span>';
          }
          const occ = (occMap.get(t) ?? 0) + 1;
          occMap.set(t, occ);
          const isDrawnSlot = idx === selfGapActive.selfDrawnIdx;
          const k = tileKind(t);
          const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(t));
          const renderedTile = renderViewerTile(t, 'hd', isDora ? 'is-dora-glow' : '', '', undefined, use3dTileImg);
          return `<span class="pr-play-hand-btn${isDrawnSlot ? ' is-drawn' : ''}" data-play-hand-key="${esc(`${t}#${occ}`)}">${idleProbSpacer}${renderedTile}</span>`;
        })
        .join('');
    } else {
      const occMap = new Map<string, number>();
      const tilesHtml = hand
        .map((t, idx) => {
          const occ = (occMap.get(t) ?? 0) + 1;
          occMap.set(t, occ);
          const isDrawn = idx === drawnIdx;
          const isDrawnAnim = isDrawn && shouldAnimateDraw;
          // Strict riichi lock: once in riichi, ONLY the drawn tile (`isDrawn`) can be clicked or drag-discarded!
          const canClick = this.riichiSelectMode
            ? !inRiichiLock && riichiTiles.has(t)
            : isHumanOwnTurn && (!inRiichiLock || isDrawn) && discardTiles.has(t);
          const isForbiddenDiscard = isHumanOwnTurn && !canClick;
          const canReorder = !this.autoSort && !isDrawn;
          const k = tileKind(t);
          const isTenpai = isHumanOwnTurn && !inRiichiLock && waitAnalysisMap.has(t);
          const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(t));
          const isSelected = this.selectedHandIdx === idx;

          // Live probability bar above tile when liveCoachMode === 'always'
          const prob = liveProbByTile.get(t) ?? liveProbByTile.get(t.replace('r', '')) ?? 0;
          const probPct = Math.round(prob * 100);
          const barH = probPct >= 1 ? Math.max(2, Math.round(Math.min(1, prob) * 34)) : 0;
          const isBest = Boolean(liveBestTile && liveBestTile === t);
          const barHtml =
            this.liveCoachMode === 'always'
              ? isHumanOwnTurn
                ? `<span class="pr-play-prob-bar${isBest ? ' is-best' : ''}">${probPct >= 1 ? `<span class="pr-play-prob-lbl">${probPct}%</span><span class="pr-play-prob-fill" style="height:${barH}px"></span>` : ''}</span>`
                : `<span class="pr-play-prob-bar is-idle" aria-hidden="true"></span>`
              : '';

          // Review-viewer-unified deal-in risk bar + % under hand tile
          const dangerHtml = hasAnyHandDealIn ? renderUnderDealInHtml(lookupTileDealIn(t)) : '';

          const tileCls = [
            canClick ? 'is-clickable' : '',
            isDora ? 'is-dora-glow' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const renderedTile = renderViewerTile(t, 'hd', tileCls, '', undefined, use3dTileImg);
          const tileInner = isDrawn
            ? `<span class="pr-play-draw-clip">${renderedTile}</span>`
            : renderedTile;

          return `
            <button
              type="button"
              class="pr-play-hand-btn${isDrawn ? ' is-drawn' : ''}${isDrawnAnim ? ' is-drawn-anim' : ''}${canClick ? ' is-clickable' : ' is-dim'}${isForbiddenDiscard ? ' is-forbidden-discard' : ''}${canReorder ? ' is-manual-reorderable' : ''}${this.riichiSelectMode && canClick ? ' is-riichi-cand' : ''}${isTenpai ? ' is-tenpai-cand' : ''}${isSelected ? ' is-selected' : ''}${isBest && this.liveCoachMode === 'always' && isHumanOwnTurn ? ' is-ai-best' : ''}"
              data-play-hand-idx="${idx}"
              data-play-hand-key="${esc(`${t}#${occ}`)}"
              data-play-hand-tile="${esc(t)}"
              data-play-can-click="${canClick ? '1' : '0'}"
              data-play-is-drawn="${isDrawn ? '1' : '0'}"
              data-play-can-reorder="${canReorder ? '1' : '0'}"
              aria-disabled="${canClick ? 'false' : 'true'}"
            >
              ${barHtml}
              ${tileInner}
              ${dangerHtml}
            </button>
          `;
        })
        .join('');
      // Reserve exact pixel-identical drawn-tile slot whenever not holding a drawn tile (0.000px horizontal drift!)
      const needDrawnSpacer = drawnIdx < 0 && hand.length % 3 === 1;
      handHtml = needDrawnSpacer
        ? `${tilesHtml}<span class="pr-play-hand-btn is-drawn is-spacer" aria-hidden="true">${idleProbSpacer}<span class="mj-tile-svg hd" aria-hidden="true"></span></span>`
        : tilesHtml;
    }

    const selfMeldsHtml = this.renderMeldsViewerHtml(g.melds[h], h, pnum, 'ml', doraKinds, hiKind);
    const selfKitaHtml = '';

    // Action buttons above hand (with thin top horizontal AI % bar when liveCoachMode === 'always')
    const showActAiBar = this.liveCoachMode === 'always' && Boolean(this.currentCoachEval?.candidates?.length);
    const actCands = showActAiBar ? this.currentCoachEval?.candidates : undefined;
    const actionBarHtml = renderCallActionBarHtml({
      humanLegal,
      isActive: isHumanOwnTurn || isHumanReact,
      riichiSelectMode: this.riichiSelectMode,
      callPickerKind: this.callPickerKind,
      ctx: {
        calledTile: g.reactionTrigger?.tile,
        calledFrom: g.reactionTrigger?.actor,
        ownerSeat: h,
        players: pnum,
        existingMelds: g.melds[h],
      },
      actCands,
    });

    const formatWaitTrayHtml = (analysis: HandWaitAnalysis | null, prefix = '대기패'): string => {
      if (!analysis || !analysis.waits.length) return '';
      const flags: string[] = [];
      if (analysis.furiten) flags.push('<span class="pr-play-wait-flag is-furiten">후리텐</span>');
      if (analysis.allNoYaku) flags.push('<span class="pr-play-wait-flag is-noyaku">역없음</span>');
      const items = analysis.waits
        .map((w) => {
          const remTxt = this.assistHighlight ? `<b>${w.remaining}매</b>` : '';
          const tagHtml =
            w.noYaku && !analysis.allNoYaku
              ? '<em class="pr-play-wait-sub is-noyaku">역×</em>'
              : w.tsumoOnly
                ? '<em class="pr-play-wait-sub is-tsumo">쯔모</em>'
                : '';
          return `<span class="pr-play-wait-item${w.noYaku ? ' is-noyaku' : ''}">${renderViewerTile(KIND_TO_STR[w.kind], 'sm')}${remTxt}${tagHtml}</span>`;
        })
        .join('');
      return `<div class="pr-play-wait-pill"><span>${esc(prefix)}</span>${flags.join('')}${items}</div>`;
    };

    const waitPreviewHtml = isHumanOwnTurn
      ? formatWaitTrayHtml(activeTileHint ? waitAnalysisMap.get(activeTileHint) ?? null : null)
      : this.tenpaiHelpOpen && currentWaitAnalysis
        ? formatWaitTrayHtml(currentWaitAnalysis, '텐파이')
        : '';
    const tenpaiHelpBtnHtml =
      !isHumanOwnTurn && currentWaitAnalysis
        ? `<button
            type="button"
            class="pr-play-tenpai-q-btn${this.tenpaiHelpOpen ? ' is-open' : ''}${currentWaitAnalysis.furiten || currentWaitAnalysis.allNoYaku ? ' is-warn' : ''}"
            id="pr-play-tenpai-q-btn"
            aria-label="텐파이 대기패 보기"
            aria-expanded="${this.tenpaiHelpOpen ? 'true' : 'false'}"
            title="텐파이 대기패 보기"
          >?</button>`
        : '';

    // Right side panel (full review-viewer-level live metrics: AI vs Actual, Opponent Tenpai %, Rank Probs, Candidate Table with Deal-in % & Expected Pts)
    const hasAnyCoachModel = buildLiveAiOptions(this.cb.getModels(), g.mode).length > 0;
    const renderTenpaiSection = (tenpaiArr?: number[]) => {
      const hasVals = Boolean(tenpaiArr && tenpaiArr.length >= pnum);
      if (!hasVals && !this.uiMinimal) return '';
      const oppChips = seatSlots
        .filter((x) => !x.isSelf)
        .map(({ s, deg }) => {
          const posLbl = deg === -90 ? '하가' : deg === 180 ? '대면' : '상가';
          const abbrHtml = this.uiMinimal
            ? `<i class="pr-play-tp-ai" title="${esc(seatLabel(s))}">${esc(seatShortAiAbbr(s))}</i>`
            : '';
          const pct = hasVals
            ? g.riichi[s]
              ? 100
              : Math.round(Math.max(0, Math.min(1, tenpaiArr![s] ?? 0)) * 100)
            : null;
          const hotCls = pct !== null ? (pct >= 50 ? ' is-hot' : pct >= 25 ? ' is-warm' : '') : '';
          return `
            <span class="pr-play-tp-chip${hotCls}" title="${esc(`${posLbl} (${seatLabel(s)})${pct !== null ? ` · 텐파이 확률 ${pct}%` : ''}`)}">
              <span class="pr-play-tp-who">${posLbl}${abbrHtml}${g.riichi[s] ? '<i class="pr-play-tp-riichi">R</i>' : ''}</span>
              <strong class="pr-play-tp-pct${hotCls}">${pct !== null ? `${pct}%` : '-'}</strong>
              <span class="pr-play-tp-bar"><i class="${hotCls}" style="width:${pct ?? 0}%"></i></span>
            </span>
          `;
        })
        .join('');
      return `
        <div class="pr-play-tenpai-strip" title="상대 텐파이 확률">
          <span class="pr-play-mini-lbl">텐파이</span>
          <div class="pr-play-tp-chips">${oppChips}</div>
        </div>
      `;
    };

    const renderValueProbsSection = (vp?: number[]) => {
      if (!vp || vp.length < pnum) return '';
      // Miai emits a 16-bin expected-score distribution [-6..+9] rather than 1st..4th placement probs.
      if (vp.length > pnum) {
        const n = vp.length;
        let meanBin = 0;
        for (let i = 0; i < n; i++) {
          const supp = -6 + (15 * i) / (n - 1);
          meanBin += (Number(vp[i]) || 0) * supp;
        }
        const sign = meanBin >= 0 ? '+' : '';
        return `
          <div class="pr-play-vp-strip" title="국면 기대가치 (Miai 분포 평균)">
            <span class="pr-play-mini-lbl">형세</span>
            <div class="pr-play-vp-inline">
              <span class="pr-play-vp-chip"><em>기대값</em><b>${sign}${meanBin.toFixed(2)}</b></span>
            </div>
          </div>
        `;
      }
      const cells = vp.slice(0, pnum).map((p, idx) => {
        const pct = Math.round(Math.max(0, Math.min(1, p)) * 100);
        return `<span class="pr-play-vp-chip"><em>${idx + 1}위</em><b>${pct}%</b></span>`;
      });
      return `
        <div class="pr-play-vp-strip" title="예상 순위 분포">
          <span class="pr-play-mini-lbl">순위</span>
          <div class="pr-play-vp-inline">${cells.join('')}</div>
        </div>
      `;
    };

    const renderCandTable = (
      cands: Array<{ action: string; prob: number; dealIn?: number; dangerPoints?: number }>,
      actualAct?: string,
      visCtx?: ActionVisualContext,
    ) => {
      const hasDi = cands.some((c) => typeof c.dealIn === 'number');
      return `
        <table class="pr-play-cand-tbl">
          <thead>
            <tr>
              <th>액션</th>
              ${hasDi ? '<th>방총</th><th>타점</th>' : ''}
              <th>추천</th>
            </tr>
          </thead>
          <tbody>
            ${cands
              .slice(0, 6)
              .map((c, idx) => {
                const pct = Math.round(c.prob * 100);
                const diPct = typeof c.dealIn === 'number' ? `${(c.dealIn * 100).toFixed(c.dealIn < 0.1 ? 1 : 0)}%` : '-';
                const diHot = typeof c.dealIn === 'number' && c.dealIn >= 0.12 ? ' is-neg' : '';
                const ptsTxt = typeof c.dangerPoints === 'number' && c.dangerPoints > 0 ? c.dangerPoints.toLocaleString() : '-';
                return `
                  <tr class="${idx === 0 ? 'is-top' : ''}${actualAct && c.action === actualAct ? ' is-actual' : ''}">
                    <td class="pr-play-ct-act">${renderActionVisualHtml(c.action, visCtx)}</td>
                    ${hasDi ? `<td class="pr-play-ct-num${diHot}">${diPct}</td><td class="pr-play-ct-num">${ptsTxt}</td>` : ''}
                    <td class="pr-play-ct-pct"><strong>${pct}%</strong></td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      `;
    };

    const coachCardHtml = (() => {
      if (this.coachLoading) {
        return `
          <section class="rv-dcard pr-play-side-card">
            <div class="rv-dcard-head"><strong>실시간 평가 AI 준비 중…</strong></div>
            <p class="pr-muted" style="font-size:0.82rem;margin:8px 0 0">AI 모델을 불러오고 있습니다.</p>
          </section>
        `;
      }
      if (this.liveCoachMode === 'off') {
        const oppList = seatSlots
          .filter((x) => !x.isSelf)
          .map(({ s, deg }) => {
            const posLbl = deg === -90 ? '하가' : deg === 180 ? '대면' : '상가';
            return `<div class="pr-play-side-opp"><span>${posLbl}</span><strong>${esc(seatLabel(s))}</strong><span>${g.scores[s].toLocaleString()}</span></div>`;
          })
          .join('');
        return `
          <section class="rv-dcard pr-play-side-card">
            <div class="rv-dcard-head">
              <strong>대국 현황</strong>
              <span class="pr-pill">${g.mode.toUpperCase()} · ${this.matchLength === 'single' ? '1국' : this.matchLength === 'east' ? '동풍전' : '반장전'}</span>
            </div>
            <div class="pr-play-side-opps">${oppList}</div>
            ${renderTenpaiSection(this.currentCoachEval?.tenpai)}
            <p class="pr-muted" style="font-size:0.8rem;margin:8px 0 0">아래 <strong>실시간 AI</strong>에서 <strong>직후 / 상시</strong>를 켜면 타가 텐파이 확률·방총률·추천 후보가 실시간으로 표시됩니다.</p>
          </section>
        `;
      }

      const coachName = this.coachOptActive?.shortLabel || 'AI';
      const matchPct = this.coachJudged > 0 ? Math.round((this.coachMatches / this.coachJudged) * 100) : 0;
      const statsStrip = `<div class="pr-play-coach-stats"><span>일치 <b>${matchPct}%</b> (${this.coachMatches}/${this.coachJudged})</span><span>악수 <b class="${this.coachBlunders > 0 ? 'is-neg' : ''}">${this.coachBlunders}</b></span></div>`;

      if (this.liveCoachMode === 'always' && this.currentCoachEval?.candidates?.length) {
        const liveVisCtx: ActionVisualContext = {
          calledTile: g.reactionTrigger?.tile,
          calledFrom: g.reactionTrigger?.actor,
          ownerSeat: h,
          players: pnum,
          existingMelds: g.melds[h],
        };
        return `
          <section class="rv-dcard pr-play-side-card">
            <div class="rv-dcard-head">
              <strong>실시간 AI 분석</strong>
              <span class="pr-pill">${esc(coachName)}</span>
            </div>
            ${statsStrip}
            ${renderTenpaiSection(this.currentCoachEval.tenpai)}
            ${renderValueProbsSection(this.currentCoachEval.valueProbs)}
            ${renderCandTable(this.currentCoachEval.candidates, undefined, liveVisCtx)}
          </section>
        `;
      }

      const fb = this.lastCoachFeedback;
      if (!fb) {
        return `
          <section class="rv-dcard pr-play-side-card">
            <div class="rv-dcard-head">
              <strong>실시간 AI 평가</strong>
              <span class="pr-pill">${esc(coachName)}</span>
            </div>
            ${statsStrip}
            ${renderTenpaiSection(this.currentCoachEval?.tenpai)}
            <p class="pr-muted" style="font-size:0.82rem;margin:8px 0 0">첫 타패 후 AI 추천·방총률·타가 텐파이 확률이 여기에 표시됩니다.</p>
          </section>
        `;
      }

      const verdictBadge =
        fb.verdict === 'match'
          ? '<span class="rv-verdict is-match">✓ AI 일치</span>'
          : fb.verdict === 'blunder'
            ? `<span class="rv-verdict is-diff">✕ 악수 (&lt;${this.blunderThresholdPct}%)</span>`
            : '<span class="rv-verdict is-diff">?! 불일치</span>';
      const fbVisCtx: ActionVisualContext = {
        calledTile: fb.calledTile,
        calledFrom: fb.calledFrom,
        ownerSeat: h,
        players: pnum,
        existingMelds: g.melds[h],
      };
      return `
        <section class="rv-dcard pr-play-side-card">
          <div class="rv-dcard-head">
            <div style="display:flex;align-items:center;gap:6px">${verdictBadge}<span class="rv-turn-tag">${esc(fb.turnLabel)}</span></div>
            <span class="pr-pill">${esc(coachName)}</span>
          </div>
          ${statsStrip}
          <div class="pr-play-fb-vs">
            <div><span>AI 추천</span><strong class="pr-play-fb-val">${renderActionVisualHtml(fb.best, fbVisCtx)}<em>${Math.round(fb.bestProb * 100)}%</em></strong></div>
            <div><span>내 선택</span><strong class="pr-play-fb-val">${renderActionVisualHtml(fb.actual, fbVisCtx)}<em>${Math.round(fb.actualProb * 100)}%</em></strong></div>
          </div>
          ${renderTenpaiSection(fb.tenpai ?? this.currentCoachEval?.tenpai)}
          ${renderValueProbsSection(fb.valueProbs ?? this.currentCoachEval?.valueProbs)}
          ${renderCandTable(fb.topCandidates, fb.actual, fbVisCtx)}
        </section>
      `;
    })();

    // Call shouts overlay (치 / 퐁 / 깡 / 리치 / 북빼기 / 론 / 쯔모) + Ryukyoku tabletop 텐파이/노텐 reveal
    const seatPosClassFor = (seat: number): string => {
      const deg = this.seatDegFor(seat);
      if (deg === 0) return 'is-bottom';
      if (deg === -90) return 'is-right';
      if (deg === 180) return 'is-top';
      return 'is-left';
    };
    const isRevealStageActive =
      (g.phase === 'round_end' || g.phase === 'match_end') &&
      (this.roundRevealStage === 'hora_reveal' || this.roundRevealStage === 'ryukyoku_reveal');

    // Board-aligned symmetric typography shouts (치 / 퐁 / 깡 / 리치 / 북빼기 / 론 / 쯔모)
    // Negative animation-delay preserves exact animation phase across mid-shout re-renders (zero restart/flicker!)
    const shoutNow = performance.now();
    const callShoutsBoardHtml = this.activeShouts.length
      ? this.activeShouts
          .map((sh) => {
            const elapsed = Math.max(0, shoutNow - sh.startedAt);
            if (elapsed >= sh.durationMs) return '';
            return `<div class="pr-play-shout ${seatPosClassFor(sh.seat)} is-kind-${sh.kind}" data-play-shout-id="${sh.id}" style="animation-duration:${sh.durationMs}ms;animation-delay:-${elapsed.toFixed(0)}ms;"><span>${esc(sh.text)}</span></div>`;
          })
          .join('')
      : '';

    // Board-aligned symmetric Tenpai/Noten typography (placed inside .rv-board so NEVER covers Shimocha hand!)
    const ryukyokuBoardBadgesHtml =
      this.roundRevealStage === 'ryukyoku_reveal' && g.lastSettlement?.kind === 'ryukyoku'
        ? (() => {
            const st = g.lastSettlement;
            const isExhaustive = (st.reason || '').includes('황패') || Boolean(st.tenpaiReveals);
            if (!isExhaustive) return '';
            const tpSet = new Set(st.tenpaiSeats ?? []);
            return seatSlots
              .map(({ s }) => {
                const isTp = tpSet.has(s);
                return `<div class="pr-play-tp-stage-badge ${seatPosClassFor(s)} ${isTp ? 'is-tenpai' : 'is-noten'}">${isTp ? '텐파이' : '노텐'}</div>`;
              })
              .join('');
          })()
        : '';

    // Ron multi-origin stone-splash pond ripples ("펑! 펑! 펑!")
    const RON_RIPPLE_NODES_HTML = [
      { x: 0, y: 0, del: '0.01s', w: 132, p: 96, sc: 2.85, c1: '#fde047', c2: '#ef4444' },
      { x: -38, y: -24, del: '0.095s', w: 112, p: 74, sc: 2.45, c1: '#fb923c', c2: '#f87171' },
      { x: 42, y: 26, del: '0.18s', w: 118, p: 78, sc: 2.55, c1: '#fef08a', c2: '#ef4444' },
      { x: -24, y: 34, del: '0.26s', w: 98, p: 64, sc: 2.25, c1: '#fca5a5', c2: '#fbbf24' },
    ]
      .map(
        (n) =>
          `<div class="pr-play-ron-node" style="--nx:${n.x}px;--ny:${n.y}px;--ndel:${n.del};--wsize:${n.w}px;--psize:${n.p}px;--rscale:${n.sc};--wcol:${n.c1};--wcol2:${n.c2}"><span class="pr-play-ron-pop"></span><span class="pr-play-ron-wave"></span><span class="pr-play-ron-wave is-w2"></span></div>`,
      )
      .join('');

    const ryukyokuRevealHtml =
      this.roundRevealStage === 'ryukyoku_reveal' && g.lastSettlement?.kind === 'ryukyoku'
        ? (() => {
            const st = g.lastSettlement;
            const isExhaustive = (st.reason || '').includes('황패') || Boolean(st.tenpaiReveals);
            const bannerTitle = isExhaustive ? '황 패 유 국' : (st.reason || '유 국');
            return `
              <div class="pr-play-reveal-layer" id="pr-play-reveal-skip">
                <div class="pr-play-reveal-banner">
                  <strong>${esc(bannerTitle)}</strong>
                </div>
              </div>
            `;
          })()
        : this.roundRevealStage === 'hora_reveal' && g.lastSettlement?.kind === 'hora'
          ? (() => {
              const firstW = g.lastSettlement.winners?.[0];
              const isRon = firstW ? !firstW.isTsumo : false;
              const fxSeat = firstW ? (isRon ? firstW.target : firstW.seat) : h;
              const posCls = seatPosClassFor(fxSeat);
              const fxBody = isRon
                ? `<span class="pr-play-hora-3d-pillar"></span><span class="pr-play-hora-3d-pillar is-p2"></span><span class="pr-play-hora-3d-pillar is-p3"></span>`
                : `<span class="pr-play-hora-3d-pillar"></span>`;
              return `
                <div class="pr-play-reveal-layer is-hora" id="pr-play-reveal-skip">
                  <div class="pr-play-hora-fx ${posCls}${isRon ? ' is-ron' : ' is-tsumo'}" aria-hidden="true">
                    ${fxBody}
                  </div>
                </div>
              `;
            })()
          : '';

    // Settlement / Match End overlay (shown ONLY after hora_reveal / ryukyoku_reveal finishes!)
    let overlayHtml = '';
    if ((g.phase === 'round_end' || g.phase === 'match_end') && g.lastSettlement && this.roundRevealStage === 'dialog') {
      const st = g.lastSettlement;
      const isHoraSettle = st.kind === 'hora' && Boolean(st.winners?.length);
      const hasRiichiWin = Boolean(st.winners?.some((w) => g.riichi[w.seat]));
      const openDora5Html = Array.from({ length: 5 }, (_, idx) => {
        const code = g.doraIndicators[idx];
        return code
          ? renderViewerTile(code, 'sm', '', '', doraIndicatorTitle(code, g.mode, '도라표시패'))
          : renderViewerTile('back', 'sm');
      }).join('');
      const uraDora5Html = Array.from({ length: 5 }, (_, idx) => {
        const code = hasRiichiWin && idx < g.doraIndicators.length ? st.uraIndicators[idx] : undefined;
        return code
          ? renderViewerTile(code, 'sm', '', '', doraIndicatorTitle(code, g.mode, '우라도라표시패'))
          : renderViewerTile('back', 'sm');
      }).join('');

      const winBlocks = isHoraSettle
        ? st.winners!
            .map((w, wi) => {
              const who = seatLabel(w.seat);
              const methodTag = w.isTsumo ? '쯔모' : '론';
              const fromNote = w.isTsumo ? '' : `${seatLabel(w.target)} 방총`;
              const handTiles = w.hand13.map((t) => renderViewerTile(t, 'sm')).join('');
              const winTileHtml = renderViewerTile(w.winTile, 'sm', 'is-hora-win-tile');
              const meldsHtml = this.renderMeldsViewerHtml(w.melds, w.seat, pnum, 'sm', doraKinds, -1);
              const yakuRowsHtml = w.eval.yaku
                .map((y) => {
                  const isYakumanY = w.eval.yakuman > 0 || y.han >= 13;
                  const hanTxt = isYakumanY ? (y.han >= 26 ? '더블' : '역만') : `${y.han}판`;
                  const hiCls = isYakumanY || y.han >= 3 ? ' is-hi' : '';
                  return `<div class="pr-hora-yaku-row${hiCls}"><span class="pr-hora-yaku-name">${esc(y.name)}</span><span class="pr-hora-yaku-han">${hanTxt}</span></div>`;
                })
                .join('');
              const scDisp = formatWinScoreDisplay(w);
              const bonusTexts = scDisp.bonuses.map((b) => b.text);
              const splitNote =
                w.isTsumo && scDisp.pureScoreText !== scDisp.totalBasePointsText.replace('점', '')
                  ? scDisp.pureScoreText
                  : '';
              const subMetaHtml = [splitNote, ...bonusTexts]
                .filter(Boolean)
                .map((t) => `<span class="pr-hora-score-sub">${esc(t)}</span>`)
                .join('');
              const tierKindCls = scDisp.tierLabel.includes('역만')
                ? ' is-yakuman'
                : scDisp.tierLabel.includes('삼배만')
                  ? ' is-sanbaiman'
                  : scDisp.tierLabel.includes('배만')
                    ? ' is-baiman'
                    : scDisp.tierLabel.includes('하네만')
                      ? ' is-haneman'
                      : ' is-mangan';
              const sealHtml =
                w.eval.yakuman > 0
                  ? `<div class="pr-hora-hanfu-seal is-yakuman" data-ripple-seal="1" role="button" tabindex="0" title="클릭하면 파동 연출"><strong>${esc(scDisp.tierLabel || '역만')}</strong></div>`
                  : `<div class="pr-hora-hanfu-seal" data-ripple-seal="1" role="button" tabindex="0" title="클릭하면 파동 연출"><strong>${w.eval.han}<span>판</span></strong>${w.eval.fu > 0 ? `<small>${w.eval.fu}부</small>` : ''}</div>`;
              const doraBandHtml =
                wi === 0
                  ? `
                    <div class="pr-hora-dora-band">
                      <div class="pr-hora-dora-group"><span class="pr-hora-dora-lbl">도라</span><div class="pr-hora-dora-tiles">${openDora5Html}</div></div>
                      <div class="pr-hora-dora-group"><span class="pr-hora-dora-lbl">우라도라</span><div class="pr-hora-dora-tiles">${uraDora5Html}</div></div>
                    </div>
                  `
                  : '';
              return `
                <div class="pr-hora-entry">
                  <div class="pr-hora-hand-band">
                    <div class="pr-hora-who-col">
                      <span class="pr-hora-who-name">${esc(who)}</span>
                      <span class="pr-hora-method-stamp${w.isTsumo ? ' is-tsumo' : ' is-ron'}">${methodTag}</span>
                      ${fromNote ? `<span class="pr-hora-from-note">${esc(fromNote)}</span>` : ''}
                    </div>
                    <div class="pr-hora-hand-rail">
                      <span class="pr-hora-conc">${handTiles}</span>
                      <span class="pr-hora-win-pick">${winTileHtml}</span>
                      ${meldsHtml ? `<span class="pr-hora-melds">${meldsHtml}</span>` : ''}
                    </div>
                  </div>
                  ${doraBandHtml}
                  <div class="pr-hora-yaku-band">
                    <div class="pr-hora-yaku-grid">${yakuRowsHtml}</div>
                    ${sealHtml}
                  </div>
                  <div class="pr-hora-score-band">
                    ${subMetaHtml ? `<div class="pr-hora-score-meta">${subMetaHtml}</div>` : '<span></span>'}
                    <div class="pr-hora-score-main">
                      ${scDisp.isLimitHand ? `<span class="pr-hora-tier-title${tierKindCls}">${esc(scDisp.tierLabel)}</span>` : ''}
                      <span class="pr-hora-pts-num">${esc(scDisp.totalBasePointsText.replace('점', ''))}<small>점</small></span>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')
        : renderExhaustiveDrawSettlementHtml(st, seatLabel, pnum, doraKinds, h);

      const doraSettleHtml = '';

      const standings = Array.from({ length: pnum }, (_, s) => ({
        seat: s,
        name: g.seatConfigs[s].name,
        score: g.scores[s],
        delta: st.deltas[s] || 0,
      })).sort((a, b) => b.score - a.score || a.seat - b.seat);

      const scoresHtml = standings
        .map((r, rankIdx) => {
          const dStr = r.delta > 0 ? `+${r.delta.toLocaleString()}` : r.delta < 0 ? r.delta.toLocaleString() : '±0';
          const dCls = r.delta > 0 ? 'is-pos' : r.delta < 0 ? 'is-neg' : '';
          return `
            <div class="pr-play-sc-row${r.seat === h ? ' is-me' : ''}">
              <span class="pr-play-sc-rank">${rankIdx + 1}위</span>
              <span class="pr-play-sc-name">${esc(r.name)}</span>
              <span class="pr-play-sc-delta ${dCls}">${dStr}</span>
              <strong>${r.score.toLocaleString()}</strong>
            </div>
          `;
        })
        .join('');

      const liveModelOpts = buildLiveAiOptions(this.cb.getModels(), g.mode);
      const applyDefaultEndModels = () => {
        this.endReviewSelectedVersions.clear();
        if (liveModelOpts.length === 0) return;
        const prismOpt = liveModelOpts.find((o) => o.model.engine === 'prism');
        if (!isNativeApp() && prismOpt) {
          this.endReviewSelectedVersions.add(prismOpt.modelVersion);
          return;
        }
        const preferred =
          liveModelOpts.find((o) => this.coachOptActive && o.modelVersion === this.coachOptActive.modelVersion) ??
          liveModelOpts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ??
          liveModelOpts[0];
        if (preferred) this.endReviewSelectedVersions.add(preferred.modelVersion);
        if (prismOpt) this.endReviewSelectedVersions.add(prismOpt.modelVersion);
        const pxrOpt = liveModelOpts.find((o) => o.model.engine === 'pxr');
        if (pxrOpt) this.endReviewSelectedVersions.add(pxrOpt.modelVersion);
      };
      if (g.phase === 'match_end' && this.endReviewSelectedVersions.size === 0 && liveModelOpts.length > 0) {
        applyDefaultEndModels();
      }
      const matchEndModelPickHtml =
        g.phase === 'match_end' && liveModelOpts.length > 0
          ? `
            <div class="pr-play-end-models">
              <div class="pr-play-end-models-hd">
                <span>복기할 모델 선택</span>
                <div class="pr-play-end-models-acts">
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-pick-core">기본값</button>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-pick-all">전체</button>
                </div>
              </div>
              <div class="pr-play-end-mchips">
                ${liveModelOpts
                  .map((o) => {
                    const sel = this.endReviewSelectedVersions.has(o.modelVersion);
                    const miaiBot = String(o.bot || '').toLowerCase();
                    const engCls =
                      o.model.engine === 'prism'
                        ? 'is-prism'
                        : o.model.engine === 'pxr'
                          ? 'is-pxr'
                          : miaiBot === 'a' || miaiBot === 'b' || miaiBot === 'c' || miaiBot === 'h'
                            ? `is-miai is-miai-${miaiBot}`
                            : 'is-miai';
                    return `<button type="button" class="pr-play-mchip ${engCls}${sel ? ' is-active' : ''}" data-play-end-mv="${esc(o.modelVersion)}">${sel ? '✓ ' : ''}${esc(o.shortLabel)}</button>`;
                  })
                  .join('')}
              </div>
            </div>
          `
          : '';
      const selectedEndCount = this.endReviewSelectedVersions.size;
      const isShowingMatchFinal = g.phase === 'match_end' && this.showMatchFinalDialog;
      const roundTitleTxt = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국${g.honba > 0 ? ` ${g.honba}본장` : ''}`;

      if (this.peekBoardOnSettle) {
        overlayHtml = `
          <div class="pr-play-peek-bar">
            <span>${esc(st.kind === 'ryukyoku' ? (st.reason || '유국') : '국 종료')} · 탁자 확인 중</span>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-peek-toggle">결과창 다시 열기</button>
            ${
              g.phase === 'round_end'
                ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-play-next-round">다음 국 →</button>`
                : !this.showMatchFinalDialog
                  ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-play-show-final">최종 결과 →</button>`
                  : ''
            }
          </div>
        `;
      } else if (isShowingMatchFinal) {
        const startPts = g.mode === '3p' ? 35000 : 25000;
        const umaTable = g.mode === '3p' ? [15, 0, -15] : [15, 5, -5, -15];
        const matchLenKo =
          this.matchLength === 'east' ? '동풍전' : this.matchLength === 'single' ? '일국전' : '반장전';
        const modeKo = g.mode === '3p' ? '3인' : '4인';

        // Per-seat match stats derived from all completed rounds
        const seatStat = Array.from({ length: pnum }, () => ({ hora: 0, dealIn: 0, riichi: 0, furo: 0 }));
        const totalRoundsPlayed = Math.max(1, g.completedRoundsEvents.length);
        for (const rndEvs of g.completedRoundsEvents) {
          const furoSeen = new Set<number>();
          for (const ev of rndEvs) {
            if (ev.type === 'hora') {
              const a = typeof ev.actor === 'number' ? ev.actor : -1;
              const t = typeof ev.target === 'number' ? ev.target : -1;
              if (a >= 0 && a < pnum) seatStat[a].hora++;
              if (t >= 0 && t < pnum && t !== a) seatStat[t].dealIn++;
            } else if (ev.type === 'reach') {
              const a = typeof ev.actor === 'number' ? ev.actor : -1;
              if (a >= 0 && a < pnum) seatStat[a].riichi++;
            } else if (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') {
              const a = typeof ev.actor === 'number' ? ev.actor : -1;
              if (a >= 0 && a < pnum) furoSeen.add(a);
            }
          }
          furoSeen.forEach((s) => {
            seatStat[s].furo++;
          });
        }

        // Compute Mahjong Soul / Tenhou Uma-adjusted Pt (with tie-averaging)
        const umaByRankIdx = standings.map((_, i) => umaTable[i] ?? 0);
        for (let i = 0; i < standings.length; ) {
          let j = i + 1;
          while (j < standings.length && standings[j].score === standings[i].score) j++;
          if (j - i > 1) {
            let sum = 0;
            for (let k = i; k < j; k++) sum += umaTable[k] ?? 0;
            const avg = sum / (j - i);
            for (let k = i; k < j; k++) umaByRankIdx[k] = avg;
          }
          i = j;
        }
        const ptByRankIdx = standings.map((r, i) => (r.score - startPts) / 1000 + umaByRankIdx[i]);
        const fmtPt = (v: number) => {
          const rounded = Math.round(v * 10) / 10;
          if (Object.is(rounded, -0) || rounded === 0) return '+0.0';
          return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}`;
        };

        const myRankIdx = Math.max(0, standings.findIndex((r) => r.seat === h));
        const myPt = ptByRankIdx[myRankIdx] ?? 0;
        const mySt = seatStat[h] ?? { hora: 0, dealIn: 0, riichi: 0, furo: 0 };
        const coachMatchRate = this.coachJudged > 0 ? Math.round((this.coachMatches / this.coachJudged) * 100) : null;
        const coachInaccCnt = Math.max(0, this.coachJudged - this.coachMatches - this.coachBlunders);

        const finalRibbonsHtml = standings
          .map((r, rankIdx) => {
            const ptVal = ptByRankIdx[rankIdx] ?? 0;
            const ptCls = ptVal > 0.05 ? 'is-pos' : ptVal < -0.05 ? 'is-neg' : 'is-flat';
            const diffFromStart = r.score - startPts;
            const diffStr =
              diffFromStart > 0
                ? `+${diffFromStart.toLocaleString()}`
                : diffFromStart < 0
                  ? diffFromStart.toLocaleString()
                  : '±0';
            const sst = seatStat[r.seat] ?? { hora: 0, dealIn: 0, riichi: 0, furo: 0 };
            const isMe = r.seat === h;
            return `
              <div class="pr-final-ribbon is-rank-${rankIdx + 1}${isMe ? ' is-me' : ''}">
                ${isMe ? '<span class="pr-final-self-rail" aria-hidden="true">자가</span>' : ''}
                <div class="pr-final-rank-col">
                  <strong class="pr-final-rank-num">${rankIdx + 1}</strong>
                  <span class="pr-final-rank-unit">위</span>
                </div>
                <div class="pr-final-ribbon-body">
                  <div class="pr-final-ribbon-top">
                    <span class="pr-final-name">${esc(r.name)}</span>
                    ${isMe ? '<span class="pr-final-me-tag">나</span>' : ''}
                    <span class="pr-final-seat-mini">화료 <b>${sst.hora}</b> · 방총 <b>${sst.dealIn}</b></span>
                  </div>
                  <div class="pr-final-ribbon-bot">
                    <strong class="pr-final-pts">${r.score.toLocaleString()}</strong>
                    <span class="pr-final-pt ${ptCls}">${fmtPt(ptVal)}</span>
                    <span class="pr-final-raw-diff">${diffStr}</span>
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        const coachInlineHtml =
          coachMatchRate !== null
            ? `
              <div class="pr-final-coach-box">
                <div class="pr-final-coach-hd">실시간 AI 일치율</div>
                <div class="pr-final-coach-val"><strong>${coachMatchRate}<span>%</span></strong></div>
                <div class="pr-final-coach-sub">판단 ${this.coachJudged} · 불일치 ${coachInaccCnt} · 악수 ${this.coachBlunders}</div>
              </div>
            `
            : '';

        overlayHtml = `
          <div class="pr-play-overlay">
            <div class="pr-play-dialog is-hora-plate is-match-final-plate">
              <div class="pr-play-dialog-head">
                <div class="pr-final-head-title">
                  <h3 class="pr-final-kicker">종국</h3>
                  <span class="pr-final-meta-tag">${esc(modeKo)} ${esc(matchLenKo)} · 총 ${totalRoundsPlayed}국</span>
                </div>
                <div class="pr-play-dialog-head-acts">
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-play-back-last-round" title="마지막 국 화료·유국 결과창으로 돌아가기">← 마지막 국</button>
                  <button type="button" class="pr-btn pr-btn-sm" id="pr-play-peek-toggle" title="결과창을 접고 탁자 위 공개된 손패를 확인합니다">탁자 보기</button>
                </div>
              </div>
              <div class="pr-final-main">
                <div class="pr-final-my-panel">
                  <div class="pr-hora-hanfu-seal is-rank-seal is-rank-seal-${myRankIdx + 1}" data-ripple-seal="1" role="button" tabindex="0" title="클릭하면 파동 연출">
                    <strong>${myRankIdx + 1}<span>위</span></strong>
                    <small class="${myPt > 0.05 ? 'is-pos' : myPt < -0.05 ? 'is-neg' : ''}">${fmtPt(myPt)}</small>
                  </div>
                  <div class="pr-final-my-ledger">
                    <div class="pr-final-ledger-item"><span>화료</span><b>${mySt.hora}</b></div>
                    <div class="pr-final-ledger-item"><span>방총</span><b>${mySt.dealIn}</b></div>
                    <div class="pr-final-ledger-item"><span>리치</span><b>${mySt.riichi}</b></div>
                    <div class="pr-final-ledger-item"><span>후로</span><b>${mySt.furo}</b></div>
                  </div>
                  ${coachInlineHtml}
                </div>
                <div class="pr-final-standings">${finalRibbonsHtml}</div>
              </div>
              ${matchEndModelPickHtml}
              <div class="pr-play-dialog-acts">
                ${
                  this.returnToViewerAfterPlayOn
                    ? `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-return-viewer">${this.playOnOrigin === 'editor' ? '← 국면 편집으로 돌아가기' : '← 아까 패보로 돌아가기'}</button>`
                    : ''
                }
                <button type="button" class="pr-btn ${this.returnToViewerAfterPlayOn ? '' : 'pr-btn-primary'}" id="pr-play-review-now">${
                  selectedEndCount > 1
                    ? `선택한 ${selectedEndCount}개 모델 비교 복기`
                    : '이 대국 바로 복기하기'
                }</button>
                ${this.cb.onOpenRawPaipuViewer ? `<button type="button" class="pr-btn" id="pr-play-view-paipu">패보 보기</button>` : ''}
                <button type="button" class="pr-btn" id="pr-play-save-jsonl">JSONL 저장</button>
                <button type="button" class="pr-btn" id="pr-play-rematch">${this.returnToViewerAfterPlayOn ? '다시 이어치기' : '다시 대국'}</button>
                ${this.returnToViewerAfterPlayOn ? '' : `<button type="button" class="pr-btn" id="pr-play-back-lobby">로비로</button>`}
              </div>
            </div>
          </div>
        `;
      } else {
        overlayHtml = `
          <div class="pr-play-overlay${st.kind === 'ryukyoku' ? ' is-clear-bg' : ''}">
            <div class="pr-play-dialog${isHoraSettle ? ' is-hora-plate' : ''}">
              <div class="pr-play-dialog-head">
                <h3>${esc(roundTitleTxt)}</h3>
                <button type="button" class="pr-btn pr-btn-sm" id="pr-play-peek-toggle" title="결과창을 접고 탁자 위 공개된 손패를 확인합니다">탁자 보기</button>
              </div>
              ${winBlocks}
              ${doraSettleHtml}
              <div class="pr-play-sc-table${isHoraSettle ? ' is-hora-strip' : ''}">${scoresHtml}</div>
              <div class="pr-play-dialog-acts">
                ${
                  g.phase === 'match_end'
                    ? `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-show-final">최종 결과 →</button>`
                    : `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-next-round">다음 국 →</button>`
                }
              </div>
            </div>
          </div>
        `;
      }
    }

    const roundLabel = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국`;
    const matchLenTagLabel =
      this.matchLength === 'east' ? '동풍전' : this.matchLength === 'single' ? '일국전' : '반장전';
    const isExhaustiveRyukyoku = Boolean(
      g.lastSettlement?.kind === 'ryukyoku' &&
        ((g.lastSettlement.reason || '').includes('황패') || Boolean(g.lastSettlement.tenpaiReveals)),
    );
    const hide2dHandFor3dReveal = Boolean(
      this.tilt3d &&
        (g.phase === 'round_end' || g.phase === 'match_end') &&
        this.roundRevealStage !== 'none' &&
        (g.lastSettlement?.winners?.some((w) => w.seat === h) ||
          isExhaustiveRyukyoku ||
          (g.lastSettlement?.kind === 'ryukyoku' && g.lastSettlement?.tenpaiSeats?.includes(h))),
    );
    const aiModeCycleLabel =
      this.liveCoachMode === 'always'
        ? 'AI: 상시'
        : this.liveCoachMode === 'after'
          ? 'AI: 직후'
          : 'AI: OFF';
    const aiModeCompactLabel =
      this.liveCoachMode === 'always'
        ? 'AI상시'
        : this.liveCoachMode === 'after'
          ? 'AI직후'
          : 'AI끔';
    const turnStatusText = isHumanOwnTurn
      ? '내 차례'
      : isHumanReact
        ? '울기 · 론'
        : this.thinkingSeat !== null
          ? 'AI 생각 중'
          : '진행 중';
    const turnStatusTitle = isHumanOwnTurn
      ? '내 차례'
      : isHumanReact
        ? '울기 / 론 선택'
        : this.thinkingSeat !== null
          ? `${seatLabel(this.thinkingSeat)} 생각 중…`
          : '진행 중';

    const isMobileLike = this.isMobileLiveDevice();
    const fsBtnLabel = this.isFullscreen
      ? isMobileLike
        ? '세로 모드'
        : '전체화면 해제'
      : isMobileLike
        ? '가로 모드'
        : '전체화면';
    const fsShortLabel = this.isFullscreen
      ? isMobileLike
        ? '세로'
        : '축소'
      : isMobileLike
        ? '가로'
        : '전체';
    const fsIconSvg = isMobileLike
      ? this.isFullscreen
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6.5" y="2.5" width="11" height="19" rx="2.2"/><line x1="10.5" y1="18.2" x2="13.5" y2="18.2"/></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="6.5" width="19" height="11" rx="2.2"/><line x1="18.2" y1="10.5" x2="18.2" y2="13.5"/></svg>`
      : this.isFullscreen
        ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
        : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

    const activeToggleCnt =
      (!this.autoSort ? 1 : 0) + (this.autoWin ? 1 : 0) + (this.noCall ? 1 : 0) + (this.autoDiscard ? 1 : 0);
    const headerDoraHtml = g.doraIndicators
      .map((t) => renderViewerTile(t, 'sm', '', '', doraIndicatorTitle(t, g.mode)))
      .join('');
    const headerDoraTip = g.doraIndicators.map((t) => doraIndicatorTitle(t, g.mode)).join(' · ');

    const masterMuted = playAudio.isMasterMuted();
    const masterPct = Math.round(playAudio.getMasterVolume() * 100);
    const masterOff = masterMuted || masterPct === 0;
    const sfxMuted = playAudio.isSfxMuted();
    const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
    const sfxOff = sfxMuted || sfxPct === 0;
    const voiceMuted = playAudio.isVoiceMuted();
    const voicePct = Math.round(playAudio.getVoiceVolume() * 100);
    const voiceOff = voiceMuted || voicePct === 0;
    const allMuted = playAudio.isAllMuted() || masterOff || (sfxOff && voiceOff);
    const mkSpeakerSvg = (muted: boolean) =>
      muted
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
    const masterIconSvg = mkSpeakerSvg(masterOff);
    const sfxIconSvg = mkSpeakerSvg(sfxOff);
    const voiceIconSvg = mkSpeakerSvg(voiceOff);
    const allMuteIconSvg = mkSpeakerSvg(allMuted);

    const canMidGameReview = g.completedRoundsEvents.length > 0 || g.roundEvents.length > 1;
    const undoCount = this.undoStack.length;
    const minimalFbBarHtml = (() => {
      if (!this.uiMinimal || this.liveCoachMode === 'off' || !this.lastCoachFeedback) return '';
      const fb = this.lastCoachFeedback;
      const fbVisCtx: ActionVisualContext = {
        calledTile: fb.calledTile,
        calledFrom: fb.calledFrom,
        ownerSeat: h,
        players: pnum,
        existingMelds: g.melds[h],
      };
      const vCls = fb.verdict === 'match' ? 'is-match' : fb.verdict === 'blunder' ? 'is-blunder' : 'is-inacc';
      const vTxt = fb.verdict === 'match' ? '✓ 일치' : fb.verdict === 'blunder' ? '✕ 악수' : '?! 불일치';
      const matchPct = this.coachJudged > 0 ? Math.round((this.coachMatches / this.coachJudged) * 100) : 0;
      return `
        <div class="pr-play-min-fb-bar ${vCls}" role="status" aria-live="polite">
          <span class="pr-play-mfb-badge ${vCls}">${vTxt}</span>
          <span class="pr-play-mfb-turn">${esc(fb.turnLabel)}</span>
          <span class="pr-play-mfb-act">${renderActionVisualHtml(fb.actual, fbVisCtx)}<em>${Math.round(fb.actualProb * 100)}%</em></span>
          ${
            fb.verdict !== 'match'
              ? `<span class="pr-play-mfb-arr">→</span><span class="pr-play-mfb-act is-best">${renderActionVisualHtml(fb.best, fbVisCtx)}<em>${Math.round(fb.bestProb * 100)}%</em></span>`
              : ''
          }
          <span class="pr-play-mfb-stat">일치 <b>${matchPct}%</b> · 악수 <b>${this.coachBlunders}</b></span>
        </div>
      `;
    })();

    const bookmarkToastHtml = this.bookmarkToastVisible
      ? `
        <div class="pr-play-bm-toast" role="status">
          <span>★ 현재 국면을 저장했습니다</span>
          <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-bm-open-memo">메모 적기</button>
        </div>
      `
      : '';

    const firstRunGuideHtml = this.firstRunGuideOpen
      ? `
        <div class="pr-play-overlay pr-play-guide-backdrop" id="pr-play-guide-backdrop">
          <div class="pr-play-dialog is-hora-plate pr-play-guide-dialog" role="dialog" aria-modal="true" aria-label="AI 대국 첫 실행 안내">
            <div class="pr-play-dialog-head">
              <div class="pr-final-head-title">
                <h3 class="pr-final-kicker pr-guide-kicker">AI 대국 안내</h3>
                <span class="pr-final-meta-tag">처음 1회만 표시</span>
              </div>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-play-guide-close" aria-label="닫기">닫기</button>
            </div>
            <div class="pr-guide-body">
              <div class="pr-guide-card">
                <div class="pr-guide-card-hd">
                  <strong>실시간 AI 가이드 수준 조정</strong>
                  <span class="pr-guide-kbd">상단 AI 버튼 · 단축키 A</span>
                </div>
                <p class="pr-guide-desc">실전처럼 가이드 없이 두거나, 타패 직후 피드백만 보거나, 매 차례 추천 타패·확률을 상시로 표시할 수 있습니다.</p>
                <div class="pr-guide-seg" role="group" aria-label="실시간 AI 가이드 수준">
                  <button type="button" class="pr-guide-opt${this.liveCoachMode === 'off' ? ' is-on' : ''}" data-guide-coach="off">
                    <b>OFF</b><span>실전 모드</span>
                  </button>
                  <button type="button" class="pr-guide-opt${this.liveCoachMode === 'after' ? ' is-on' : ''}" data-guide-coach="after">
                    <b>직후</b><span>버린 뒤 평가</span>
                  </button>
                  <button type="button" class="pr-guide-opt${this.liveCoachMode === 'always' ? ' is-on' : ''}" data-guide-coach="always">
                    <b>상시</b><span>매 턴 추천</span>
                  </button>
                </div>
              </div>
              <div class="pr-guide-card">
                <div class="pr-guide-card-hd">
                  <strong>2D · 3D 탁자 시점 지원</strong>
                  <span class="pr-guide-kbd">상단 2D / 3D 버튼</span>
                </div>
                <p class="pr-guide-desc">깔끔한 2D 탑뷰뿐만 아니라 입체 3D 탁자 버전도 지원합니다. 대국 중에도 버튼 한 번으로 즉시 전환할 수 있어요.</p>
                <div class="pr-guide-seg is-2col" role="group" aria-label="탁자 시점">
                  <button type="button" class="pr-guide-opt${!this.tilt3d ? ' is-on' : ''}" data-guide-view="2d">
                    <b>2D 탁자</b><span>깔끔한 평면 탑뷰</span>
                  </button>
                  <button type="button" class="pr-guide-opt${this.tilt3d ? ' is-on' : ''}" data-guide-view="3d">
                    <b>3D 탁자</b><span>입체 원근 시점</span>
                  </button>
                </div>
              </div>
            </div>
            <div class="pr-play-dialog-acts">
              <button type="button" class="pr-btn pr-btn-primary" id="pr-play-guide-start">대국 시작하기</button>
            </div>
          </div>
        </div>
      `
      : '';

    const memoSheetHtml = this.memoSheetOpen
      ? `
        <div class="pr-play-overlay pr-play-memo-backdrop">
          <div class="pr-play-dialog pr-play-memo-dialog" role="dialog" aria-modal="true" aria-label="국면 메모">
            <div class="pr-play-dialog-head">
              <h3>★ 국면 메모 · AI 일시정지됨</h3>
              <button type="button" class="pr-btn pr-btn-sm" id="pr-play-memo-cancel">닫고 재개</button>
            </div>
            <div class="pr-play-memo-tags">
              ${LIVE_MEMO_TAGS.map((tg) => {
                const on = this.activeMemoTags.has(tg);
                return `<button type="button" class="pr-play-mchip${on ? ' is-active' : ''}" data-play-memo-tag="${esc(tg)}">${esc(tg)}</button>`;
              }).join('')}
            </div>
            <textarea
              id="pr-play-memo-input"
              class="pr-textarea pr-play-memo-ta"
              rows="3"
              placeholder="고민했던 이유나 복기할 포인트를 간단히 적어두세요…"
            >${esc(this.activeMemoText)}</textarea>
            <div class="pr-play-dialog-acts">
              <button type="button" class="pr-btn pr-btn-primary" id="pr-play-memo-save">저장 후 대국 재개</button>
              <button type="button" class="pr-btn" id="pr-play-memo-cancel-2">취소</button>
            </div>
          </div>
        </div>
      `
      : '';

    const feedbackIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="13" x2="13" y2="13"/></svg>`;
    const immersiveIconSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
    const immersiveExitIconSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;
    const immersiveExitBtnHtml = this.isImmersive
      ? `<div class="pr-play-immersive-corner"><button type="button" class="pr-play-immersive-exit is-fb-icon" data-play-feedback-btn="1" title="피드백 · 버그 제보" aria-label="피드백 · 버그 제보">${feedbackIconSvg}</button><button type="button" class="pr-play-immersive-exit" id="pr-play-immersive-exit" data-play-immersive-btn="1" title="몰입 모드 해제" aria-label="몰입 모드 해제">${immersiveExitIconSvg}<span>몰입 해제</span></button></div>`
      : '';

    const quitBtnLabel = this.returnToViewerAfterPlayOn
      ? this.playOnOrigin === 'editor'
        ? '← 국면 편집'
        : '← 패보 복기'
      : '종료';
    const quitBtnTitle = this.returnToViewerAfterPlayOn
      ? this.playOnOrigin === 'editor'
        ? '방금 편집하던 국면 화면으로 돌아가기'
        : '아까 보던 패보 복기 화면으로 돌아가기'
      : '대국 종료';
    const playMinStripHtml = this.uiMinimal || this.isFullscreen
      ? `
        <div class="pr-play-min-strip" role="toolbar" aria-label="AI 대국 빠른 도구">
          <div class="pr-play-min-group is-left">
            <button type="button" class="miai-corner-btn ${this.returnToViewerAfterPlayOn ? 'is-active' : 'is-danger'}" data-play-quit-btn="1" title="${quitBtnTitle}">${quitBtnLabel}</button>
            <button type="button" class="miai-corner-btn" data-play-review-btn="1" ${!canMidGameReview ? 'disabled' : ''} title="지금까지 수순 중간 복기">복기</button>
            ${this.cb.onOpenInEditor ? `<button type="button" class="miai-corner-btn" data-play-edit-board-btn="1" ${g.roundEvents.length === 0 ? 'disabled' : ''} title="현재 국면을 국면 제작기에서 자유 편집">편집</button>` : ''}
            <button type="button" class="miai-corner-btn" data-play-undo-btn="1" ${undoCount === 0 ? 'disabled' : ''} title="직전 판단으로 무르기 (Z)"><span class="pr-min-hide-sm">↶ </span>무르기</button>
            <button type="button" class="miai-corner-btn is-star-btn" data-play-bm-btn="1" title="1탭 국면 저장 · 길게 눌러 메모">★</button>
            <button type="button" class="miai-corner-btn is-icon-btn is-fb-icon-btn" data-play-feedback-btn="1" title="피드백 · 버그 제보" aria-label="피드백 · 버그 제보">${feedbackIconSvg}</button>
          </div>
          <div class="pr-play-min-group is-right">
            ${
              hasAnyCoachModel
                ? `<button type="button" class="miai-corner-btn${this.liveCoachMode !== 'off' ? ' is-active' : ''}" data-play-toggle-ai-btn="1" title="실시간 AI 전환 (A: OFF → 직후 → 상시)"><span class="pr-min-hide-sm">${aiModeCycleLabel}</span><span class="pr-min-show-sm">${aiModeCompactLabel}</span></button>
                   <button type="button" class="miai-corner-btn${this.showDangerBar ? ' is-active' : ''}" data-play-toggle-danger-btn="1" title="패별 방총 위험도 켜기/끄기">위험도</button>`
                : ''
            }
            <button type="button" class="miai-corner-btn is-icon-btn${!allMuted ? ' is-active' : ''}${this.volPopoverOpen ? ' is-pop-open' : ''}" data-play-vol-pop-btn="1" aria-expanded="${this.volPopoverOpen ? 'true' : 'false'}" aria-haspopup="dialog" title="볼륨 조절" aria-label="볼륨 조절">${allMuteIconSvg}</button>
            <button type="button" class="miai-corner-btn is-immersive-btn${this.isImmersive ? ' is-active' : ''}" data-play-immersive-btn="1" title="게임판만 보이는 몰입 모드 (I)">${immersiveIconSvg}<span>몰입</span></button>
            <button type="button" class="miai-corner-btn is-orient-btn${this.isFullscreen ? ' is-active' : ''}" data-play-fs-btn="1" title="${esc(fsBtnLabel)}">${fsIconSvg}<span>${esc(fsShortLabel)}</span></button>
            <button type="button" class="miai-corner-btn${this.tilt3d ? ' is-active' : ''}" data-play-toggle-3d="1" title="${this.tilt3d ? '2D 탑뷰 탁자로 전환' : '3D 탁자 시점으로 전환'}">${this.tilt3d ? '3D' : '2D'}</button>
            <button type="button" class="miai-corner-btn is-uimode" data-play-toggle-uimode="1" title="상세 UI로 전환">상세<span class="pr-min-hide-sm"> UI</span></button>
          </div>
        </div>
      `
      : '';

    if (!this.tileSvgsPreloaded && typeof Image !== 'undefined') {
      this.tileSvgsPreloaded = true;
      const codes = [
        '1m','2m','3m','4m','5m','0m','6m','7m','8m','9m',
        '1p','2p','3p','4p','5p','0p','6p','7p','8p','9p',
        '1s','2s','3s','4s','5s','0s','6s','7s','8s','9s',
        'E','S','W','N','P','F','C',
      ];
      for (const c of codes) {
        const im = new Image();
        im.src = `/portal/tiles/${c}.svg`;
      }
    }

    const preserved3dCanvas =
      this.tilt3d && this.table3dCanvasEl && this.table3dRenderer ? this.table3dCanvasEl : null;

    const volPopoverHtml =
      this.volPopoverOpen && (this.uiMinimal || this.isFullscreen)
        ? `
        <div class="pr-play-vol-popover" id="pr-play-vol-popover" role="dialog" aria-label="볼륨 조절">
          <div class="pr-play-vol-pop-row is-primary${masterOff ? ' is-muted' : ''}" data-play-master-wrap="1">
            <button type="button" class="pr-play-vol-pop-mute${!masterOff ? ' is-on' : ''}" data-play-mute-master="1" aria-pressed="${masterMuted ? 'true' : 'false'}" title="${masterMuted ? '마스터 음소거 해제' : '마스터 음소거'}" aria-label="${masterMuted ? '마스터 음소거 해제' : '마스터 음소거'}">${masterIconSvg}</button>
            <span class="pr-play-vol-pop-lbl">마스터</span>
            <input type="range" class="pr-play-vol-slider" data-play-master-slider="1" min="0" max="100" value="${masterPct}" ${masterMuted ? 'disabled' : ''} aria-label="마스터 볼륨" />
            <span class="pr-play-vol-pct" data-play-master-pct="1">${masterPct}%</span>
          </div>
          <div class="pr-play-vol-pop-row is-sub${sfxOff ? ' is-muted' : ''}${masterOff ? ' is-master-muted' : ''}" data-play-sfx-wrap="1">
            <button type="button" class="pr-play-vol-pop-mute${!sfxOff && !masterOff ? ' is-on' : ''}" data-play-mute-sfx="1" aria-pressed="${sfxMuted ? 'true' : 'false'}" title="${sfxMuted ? '효과음 음소거 해제' : '효과음 음소거'}" aria-label="${sfxMuted ? '효과음 음소거 해제' : '효과음 음소거'}">${sfxIconSvg}</button>
            <span class="pr-play-vol-pop-lbl">효과음</span>
            <input type="range" class="pr-play-vol-slider" data-play-sfx-slider="1" min="0" max="100" value="${sfxPct}" ${sfxMuted || masterOff ? 'disabled' : ''} aria-label="효과음 볼륨" />
            <span class="pr-play-vol-pct" data-play-sfx-pct="1">${sfxPct}%</span>
          </div>
          <div class="pr-play-vol-pop-row is-sub${voiceOff ? ' is-muted' : ''}${masterOff ? ' is-master-muted' : ''}" data-play-voice-wrap="1">
            <button type="button" class="pr-play-vol-pop-mute${!voiceOff && !masterOff ? ' is-on' : ''}" data-play-mute-voice="1" aria-pressed="${voiceMuted ? 'true' : 'false'}" title="${voiceMuted ? '음성 음소거 해제' : '음성 음소거'}" aria-label="${voiceMuted ? '음성 음소거 해제' : '음성 음소거'}">${voiceIconSvg}</button>
            <span class="pr-play-vol-pop-lbl">음성</span>
            <input type="range" class="pr-play-vol-slider" data-play-voice-slider="1" min="0" max="100" value="${voicePct}" ${voiceMuted || masterOff ? 'disabled' : ''} aria-label="음성 볼륨" />
            <span class="pr-play-vol-pct" data-play-voice-pct="1">${voicePct}%</span>
          </div>
        </div>
      `
        : '';

    this.container.innerHTML = `
      <div class="pr-viewer-wrap pr-play-room-wrap${this.uiMinimal ? ' is-play-minimal' : ''}">
        <div class="rv-room pr-play-rv-room${this.uiMinimal ? ' is-ui-minimal' : ''}">
          <div class="rv-table-pane">
            ${playMinStripHtml}
            ${volPopoverHtml}
            ${immersiveExitBtnHtml}
            <div class="rv-table-head pr-play-rv-head">
              <div class="rv-head-left">
                ${
                  this.returnToViewerAfterPlayOn
                    ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-play-quit-btn="1" title="${quitBtnTitle}">${this.playOnOrigin === 'editor' ? '← 국면 편집으로' : '← 패보 복기로'}</button>`
                    : ''
                }
                <strong>${esc(roundLabel)}${g.honba > 0 ? ` ${g.honba}본장` : ''}</strong>
                <span class="pr-pill">${g.mode.toUpperCase()}</span>
                <span class="pr-muted pr-play-head-wall" style="font-size:0.8rem">남은 패 ${g.remainingWall + (pendingHideDraw ? 1 : 0)}장</span>
                <span class="pr-play-head-dora" title="${esc(headerDoraTip)}"><span class="pr-muted" style="font-size:0.75rem">도라표시패</span>${headerDoraHtml}</span>
              </div>
              <div class="rv-head-right">
                <span class="pr-play-vol-inline${masterOff ? ' is-muted' : ''}" data-play-master-wrap="1">
                  <button type="button" class="pr-play-tog${!masterOff ? ' is-on' : ''}" data-play-mute-master="1" aria-pressed="${masterMuted ? 'true' : 'false'}" title="${masterMuted ? '마스터 음소거 해제' : '마스터 음소거'}">${masterIconSvg}<span>마스터</span></button>
                  <input type="range" class="pr-play-vol-slider" data-play-master-slider="1" min="0" max="100" value="${masterPct}" ${masterMuted ? 'disabled' : ''} aria-label="마스터 볼륨" title="마스터 ${masterPct}%" />
                </span>
                <button type="button" class="pr-play-tog" data-play-undo-btn="1" ${undoCount === 0 ? 'disabled' : ''} title="직전 판단으로 무르기 (Z)">↶ 무르기</button>
                <button type="button" class="pr-play-tog" data-play-bm-btn="1" title="1탭 국면 저장 · 길게 눌러 메모">★ 저장</button>
                <button type="button" class="pr-play-tog pr-play-fb-tog" data-play-feedback-btn="1" title="피드백 · 버그 제보" aria-label="피드백 · 버그 제보">${feedbackIconSvg}<span>피드백</span></button>
                ${this.cb.onOpenInEditor ? `<button type="button" class="pr-play-tog" data-play-edit-board-btn="1" ${g.roundEvents.length === 0 ? 'disabled' : ''} title="현재 국면을 국면 제작기에서 바로 편집·분석">국면 편집</button>` : ''}
                <button type="button" class="pr-play-tog${this.tilt3d ? ' is-on' : ''}" data-play-toggle-3d="1" title="${this.tilt3d ? '2D 탑뷰 탁자로 전환' : '3D 탁자 시점으로 전환'}">${this.tilt3d ? '3D' : '2D'}</button>
                <button type="button" class="pr-play-tog" data-play-toggle-uimode="1" title="단순 UI로 전환">단순 UI</button>
                <button type="button" class="pr-play-tog pr-play-immersive-btn${this.isImmersive ? ' is-on' : ''}" id="pr-play-immersive" data-play-immersive-btn="1" title="게임판만 보이는 몰입 모드 (I)">${immersiveIconSvg}<span>몰입 모드</span></button>
                <button type="button" class="pr-play-tog pr-play-fs-btn${this.isFullscreen ? ' is-on' : ''}" id="pr-play-fullscreen" data-play-fs-btn="1" title="${esc(fsBtnLabel)}">${fsIconSvg}<span>${esc(fsBtnLabel)}</span></button>
                ${
                  hasAnyCoachModel
                    ? `<button type="button" class="pr-play-tog${this.liveCoachMode !== 'off' ? ' is-on' : ''}" id="pr-play-cycle-ai" data-play-toggle-ai-btn="1" title="실시간 AI 전환 (A: OFF → 직후 → 상시)">${aiModeCycleLabel}</button>`
                    : ''
                }
                <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-review" data-play-review-btn="1" ${!canMidGameReview ? 'disabled' : ''}>복기</button>
                ${
                  this.returnToViewerAfterPlayOn
                    ? ''
                    : `<button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-play-quit" data-play-quit-btn="1">${quitBtnLabel}</button>`
                }
              </div>
            </div>

            ${(() => {
              const activeImg = this.getActiveCustomMatImage();
              const matPal = resolveMatTheme(this.tableMatTheme, this.customMatColor);
              const darkMode = document.documentElement.dataset.theme === 'dark';
              const surround = resolve2DTableSurround({
                matTheme: this.tableMatTheme,
                customMatColor: activeImg ? '' : this.customMatColor,
                imageDominantColor: activeImg ? this.customMatImageAvgColor : '',
                darkTheme: darkMode,
                customSurroundColor: this.customSurroundColor,
              });
              const stageInlineParts: string[] = [];
              if (!activeImg && this.customMatColor) {
                stageInlineParts.push(`--pr-cbox-bg:${matPal.matEdge}`);
                stageInlineParts.push(`--pr-cbox-border:${matPal.isDarkMat ? 'rgba(255,255,255,0.32)' : 'rgba(60,46,28,0.34)'}`);
              }
              if (this.customTileBackColor) {
                const tbPal = resolveTileBackTheme(this.tileBackTheme, this.customTileBackColor);
                stageInlineParts.push(`--pr-tile-back-mid:${tbPal.mid}`);
                stageInlineParts.push(`--pr-tile-back-light:${tbPal.light}`);
                stageInlineParts.push(`--pr-tile-back-dark:${tbPal.dark}`);
              }
              if (!this.tilt3d) {
                stageInlineParts.push(`background:${surround.background}`);
                stageInlineParts.push(`--pr-2d-board-border:${surround.borderColor}`);
              }
              const lc = this.lastLayoutCache;
              const initMobilePort = lc ? lc.isMobilePort : (window.innerWidth <= 520 && window.innerWidth < window.innerHeight);
              const initWidePort = lc ? lc.isWidePort : (window.innerWidth > 520 && window.innerWidth / Math.max(1, window.innerHeight) < 0.85);
              const initShortLand = lc ? lc.isShortLand : (window.innerHeight <= 560 && window.innerWidth > window.innerHeight);
              if (lc?.bottomPx) stageInlineParts.push(`--pr-3d-hand-bottom-px:${lc.bottomPx}`);
              if (lc?.handHPx) stageInlineParts.push(`--pr-3d-hand-h-px:${lc.handHPx}`);
              if (lc?.dockBottomPx) stageInlineParts.push(`--pr-3d-dock-bottom-px:${lc.dockBottomPx}`);
              const stageStyleAttr = stageInlineParts.length ? ` style="${stageInlineParts.join(';')};"` : '';
              const outerStyleAttr =
                !this.tilt3d && (activeImg || this.customMatColor)
                  ? ` style="${
                      activeImg
                        ? `background:url('${esc(activeImg)}') center/cover no-repeat !important;`
                        : `background:radial-gradient(circle at 50% 45%, ${matPal.matCenter} 0%, ${matPal.matMid} 68%, ${matPal.matEdge} 100%) !important;`
                    }"`
                  : '';
              return `<div class="rv-table-stage pr-play-stage${this.tilt3d ? ' is-tilt-3d' : ''}${initMobilePort ? ' is-mobile-portrait' : ''}${initWidePort ? ' is-wide-portrait' : ''}${initShortLand ? ' is-short-landscape' : ''}${this.visualMode === 'motion' ? ' is-motion-mode' : ' is-classic-mode'}${this.roundRevealStage === 'hora_reveal' ? ' is-hora-impact' : ''}" data-mat-theme="${this.tableMatTheme}" data-mat-tone="${activeImg || matPal.isDarkMat ? 'dark' : 'light'}" data-mat-custom-color="${!activeImg && this.customMatColor ? '1' : '0'}" data-mat-custom-img="${activeImg ? '1' : '0'}" data-surround-tone="${surround.isDarkSurround ? 'dark' : 'light'}" data-tile-back="${this.tileBackTheme}"${stageStyleAttr}>
              ${bookmarkToastHtml}
              <div class="pr-play-drag-hint" id="pr-play-drag-hint" aria-hidden="true">${this.riichiSelectMode ? '놓으면 리치 선언' : '놓으면 타패'}</div>
              <div class="rv-board-outer" id="pr-play-board-outer"${outerStyleAttr}>`;
            })()}
                ${this.tilt3d ? `<canvas class="pr-play-3d-canvas" id="pr-play-3d-canvas"></canvas>` : ''}
                ${this.tilt3d && (callShoutsBoardHtml || ryukyokuBoardBadgesHtml) ? `<div class="pr-play-3d-hud-layer">${ryukyokuBoardBadgesHtml}${callShoutsBoardHtml}</div>` : ''}
                ${!this.tilt3d || this.roundRevealStage === 'ryukyoku_reveal' ? ryukyokuRevealHtml : ''}
                ${
                  this.tilt3d
                    ? ''
                    : `<div class="rv-board"${this.lastLayoutCache?.rvScale ? ` style="--rv-scale:${this.lastLayoutCache.rvScale}"` : ''}>
                  ${seatGroupsHtml}
                  <div class="rv-center-box${this.showScoreDiff || this.centerDiffHovered ? ' is-diff-pinned' : ''}" id="pr-play-center-box" title="호버: 점수차 미리보기 · 클릭: 1.5초 고정 (재클릭 해제)">
                    <div class="rv-center-core">
                      <span class="rv-core-rt-tag ${this.matchLength === 'single' ? 'is-single' : this.matchLength === 'east' ? 'is-east' : 'is-south'}">${esc(matchLenTagLabel)}</span>
                      <div class="rv-dora-row" aria-label="도라표시패">${doraSlots.join('')}</div>
                      <div class="rv-round-name">${esc(roundLabel)}</div>
                      <div class="rv-center-meta">
                        <span>남은 패 <b>${g.remainingWall + (pendingHideDraw ? 1 : 0)}</b>장</span>
                      </div>
                      <div class="rv-tenbo-row">
                        <span class="rv-tenbo-item${g.honba > 0 ? ' is-nonzero' : ''}" title="본장 (연장봉) ${g.honba}개">
                          <span class="rv-tenbo is-honba" aria-hidden="true"><svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="6.4" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="3.4" r="1.15" fill="#0f172a"/><circle cx="6.4" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="10.8" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="15.2" cy="6.6" r="1.15" fill="#0f172a"/><circle cx="19.6" cy="6.6" r="1.15" fill="#0f172a"/></svg></span>
                          <b>×${g.honba}</b>
                        </span>
                        <span class="rv-tenbo-item${g.kyotaku > 0 ? ' is-nonzero is-riichi' : ''}" title="공탁 (리치봉) ${g.kyotaku}개">
                          <span class="rv-tenbo is-riichi" aria-hidden="true"><svg class="rv-tenbo-svg" viewBox="0 0 26 10" width="26" height="10" shape-rendering="geometricPrecision"><rect x="0.6" y="0.6" width="24.8" height="8.8" rx="4.4" fill="#ffffff" stroke="#9e917d" stroke-width="1"/><circle cx="13" cy="5" r="2.35" fill="#dc2626"/></svg></span>
                          <b>×${g.kyotaku}</b>
                        </span>
                      </div>
                    </div>
                    ${compassEdgesHtml}
                  </div>
                  ${seatPlatesHtml}
                  ${ryukyokuBoardBadgesHtml}
                  ${callShoutsBoardHtml}
                </div>`
                }
              </div>

              ${(() => {
                const lc = this.lastLayoutCache;
                const sbStyleParts: string[] = [];
                if (lc?.hdW) sbStyleParts.push(`--hd-w:${lc.hdW}`);
                if (lc?.mlW) sbStyleParts.push(`--ml-w:${lc.mlW}`);
                if (lc?.shiftX) sbStyleParts.push(`--pr-3d-hand-shift-x:${lc.shiftX}`);
                if (lc?.bottomPx) sbStyleParts.push(`--pr-3d-hand-bottom-px:${lc.bottomPx}`);
                const sbStyleAttr = sbStyleParts.length ? ` style="${sbStyleParts.join(';')};"` : '';
                return `<div class="rv-self-bar pr-play-self-bar${this.riichiSelectMode ? ' is-riichi-select' : ''}${this.showDangerBar || hasAnyHandDealIn ? ' has-dealin-under' : ''}${lc?.compact ? ' is-compact-hand' : ''}${hide2dHandFor3dReveal ? ' is-3d-win-hidden' : ''}" id="pr-play-self-bar"${sbStyleAttr}>`;
              })()}
                <div class="pr-play-left-ctrl-wrap" id="pr-play-left-ctrl">
                  <span class="pr-play-turn-badge${isHumanOwnTurn || isHumanReact ? ' is-my-turn' : ''}" title="${esc(turnStatusTitle)}">${esc(turnStatusText)}</span>
                  <button type="button" class="pr-play-mob-ctrl-btn${activeToggleCnt > 0 ? ' is-on' : ''}" id="pr-play-mob-ctrl-toggle" aria-expanded="${this.mobCtrlOpen ? 'true' : 'false'}">
                    옵션${activeToggleCnt > 0 ? ` (${activeToggleCnt})` : ''} ▾
                  </button>
                  <div class="pr-play-left-controls${this.mobCtrlOpen ? ' is-open' : ''}">
                    <button type="button" class="pr-play-lbtn${this.autoSort ? ' is-on' : ''}" id="pr-play-tog-autosort" title="끄면 손패를 좌우로 드래그해 수동 리패할 수 있습니다">자동 정리</button>
                    <button type="button" class="pr-play-lbtn${this.autoWin ? ' is-on' : ''}" id="pr-play-tog-autowin">자동 화료</button>
                    <button type="button" class="pr-play-lbtn${this.noCall ? ' is-on' : ''}" id="pr-play-tog-nocall">후로 없음</button>
                    <button type="button" class="pr-play-lbtn${this.autoDiscard ? ' is-on' : ''}" id="pr-play-tog-autodiscard">자동 버림</button>
                    <button type="button" class="pr-play-lbtn${this.showTsumogiri ? ' is-on' : ''}" id="pr-play-tog-tsumogiri-mob" title="버림패 쯔모기리·테다시 음영 구분 켜기/끄기">쯔·테 구분</button>
                    <button type="button" class="pr-play-lbtn${this.visualMode === 'motion' ? ' is-on' : ''}" id="pr-play-tog-motion-mob" title="타패 곡선 이동·손패 정렬 모션 켜기/끄기">모션</button>
                    <button type="button" class="pr-play-lbtn${this.tilt3d ? ' is-on' : ''}" id="pr-play-tog-tilt3d-mob" title="3D 모드 켜기/끄기">3D 탁자</button>
                  </div>
                </div>
                <div class="pr-play-action-tray">
                  ${waitPreviewHtml}
                  <div class="pr-play-action-bar">${actionBarHtml}</div>
                </div>
                <div class="rv-self-row pr-play-self-row">
                  <div class="rv-self-tiles pr-play-self-tiles">${handHtml}</div>
                  ${!this.tilt3d && (selfMeldsHtml || selfKitaHtml) ? `<div class="rv-self-melds">${selfMeldsHtml}${selfKitaHtml}</div>` : ''}
                  ${tenpaiHelpBtnHtml}
                </div>
              </div>

              ${(() => {
                const aiMode = this.liveCoachMode;
                const aiShort = aiMode === 'always' ? 'AI상시' : aiMode === 'after' ? 'AI직후' : 'AI끔';
                const aiFull = aiMode === 'always' ? 'AI 항상 보기' : aiMode === 'after' ? 'AI 버린 직후' : 'AI 끄기';
                return `
              <div class="pr-play-3d-left-dock${this.dock3dExpanded ? ' is-expanded' : ''}${g.mode === '3p' ? ' is-3p' : ''}" id="pr-play-3d-left-dock" role="toolbar" aria-label="자동 옵션 툴바">
                <button type="button" class="pr-3d-dock-btn${this.autoSort ? ' is-on' : ''}" data-3d-dock="autosort" title="패 자동 정리"><span class="pr-3d-dock-kanji">정</span><span class="pr-3d-dock-lbl">패 정리</span></button>
                <button type="button" class="pr-3d-dock-btn${this.autoWin ? ' is-on' : ''}" data-3d-dock="autowin" title="자동 화료"><span class="pr-3d-dock-kanji">화</span><span class="pr-3d-dock-lbl">자동 화료</span></button>
                <button type="button" class="pr-3d-dock-btn${this.noCall ? ' is-on' : ''}" data-3d-dock="nocall" title="후로 끄기"><span class="pr-3d-dock-kanji">후</span><span class="pr-3d-dock-lbl">후로 끄기</span></button>
                <button type="button" class="pr-3d-dock-btn${this.autoDiscard ? ' is-on' : ''}" data-3d-dock="autodiscard" title="자동 쯔모기리"><span class="pr-3d-dock-kanji">버</span><span class="pr-3d-dock-lbl">쯔모기리</span></button>
                ${g.mode === '3p' ? `<button type="button" class="pr-3d-dock-btn${this.autoKita ? ' is-on' : ''}" data-3d-dock="autokita" title="3마 자동 북빼기"><span class="pr-3d-dock-kanji">북</span><span class="pr-3d-dock-lbl">자동 북빼기</span></button>` : ''}
                ${hasAnyCoachModel ? `<button type="button" class="pr-3d-dock-btn is-ai-btn${aiMode !== 'off' ? ' is-on' : ''}${aiMode === 'after' ? ' is-after' : ''}" data-3d-dock="aimode" title="실시간 AI 전환 · 단축키 A: OFF → 직후 → 상시"><span class="pr-3d-dock-kanji pr-3d-dock-ai-k">AI</span><span class="pr-3d-dock-ai-mob" aria-hidden="true">${aiShort}</span><span class="pr-3d-dock-lbl">${aiFull}</span></button>` : ''}
                <button type="button" class="pr-3d-dock-toggle" id="pr-play-3d-dock-toggle" title="${this.dock3dExpanded ? '툴바 접기' : '툴바 펼치기'}" aria-expanded="${this.dock3dExpanded ? 'true' : 'false'}"><span>${this.dock3dExpanded ? '◀' : '▶'}</span></button>
                ${hasAnyCoachModel ? `<span class="pr-3d-dock-ai-mini${aiMode === 'after' ? ' is-after' : aiMode === 'always' ? ' is-always' : ''}" aria-hidden="true">${aiShort}</span>` : ''}
              </div>
                `;
              })()}
              ${(() => {
                const waitInfoDock = resolveTenpaiWaitDockInfo({
                  isHumanOwnTurn,
                  activeTileHint,
                  drawnTile: drawn,
                  waitAnalysisMap,
                  currentWaitAnalysis,
                });
                const hasWaitsDock = Boolean(waitInfoDock && waitInfoDock.waits.length > 0);
                return `
                  <div class="pr-play-3d-wait-dock${hasWaitsDock ? '' : ' hidden'}" id="pr-play-3d-wait-dock">
                    <button type="button" class="pr-3d-wait-btn${hasWaitsDock ? ' is-ready' : ''}" id="pr-play-3d-wait-btn" title="마우스를 올리거나 누르고 있는 동안 대기패 표시">
                      <span class="pr-3d-wait-q">?</span><span>대기패</span>
                    </button>
                    <div class="pr-3d-wait-pop" id="pr-play-3d-wait-pop">${hasWaitsDock ? formatWaitTrayHtml(waitInfoDock, '대기패') : ''}</div>
                  </div>
                `;
              })()}

              ${overlayHtml}
              ${memoSheetHtml}
              ${firstRunGuideHtml}
            </div>
          </div>

          <div class="rv-side-col pr-play-side-col">
            ${coachCardHtml}
            ${minimalFbBarHtml}
            <section class="rv-controls-dock pr-play-dock">
              <div class="pr-play-dock-row">
                <span>AI 속도</span>
                <div class="seg">
                  <button type="button" class="seg-btn${this.aiPace === 'instant' ? ' active' : ''}" data-live-pace="instant">즉시</button>
                  <button type="button" class="seg-btn${this.aiPace === 'fast' ? ' active' : ''}" data-live-pace="fast">빠름</button>
                  <button type="button" class="seg-btn${this.aiPace === 'normal' ? ' active' : ''}" data-live-pace="normal">보통</button>
                  <button type="button" class="seg-btn${this.aiPace === 'slow' ? ' active' : ''}" data-live-pace="slow">느림</button>
                  <button type="button" class="seg-btn${this.aiPace === 'natural' ? ' active' : ''}" data-live-pace="natural" title="상황·고민 정도에 따라 사람처럼 자연스럽게 딜레이">자연</button>
                </div>
              </div>
              <div class="pr-play-dock-row pr-play-dock-vol-row">
                <span>마스터 볼륨</span>
                <div class="pr-play-vol-dock${masterOff ? ' is-muted' : ''}" data-play-master-wrap="1">
                  <button type="button" class="pr-play-tog${!masterOff ? ' is-on' : ''}" data-play-mute-master="1" aria-pressed="${masterMuted ? 'true' : 'false'}" title="${masterMuted ? '마스터 음소거 해제' : '마스터 음소거'}">${masterIconSvg}</button>
                  <input type="range" class="pr-play-vol-slider" data-play-master-slider="1" min="0" max="100" value="${masterPct}" ${masterMuted ? 'disabled' : ''} aria-label="마스터 볼륨" />
                  <span class="pr-play-vol-pct" data-play-master-pct="1">${masterPct}%</span>
                </div>
              </div>
              ${this.renderAudioMixerHtml('dock')}
              <div class="pr-play-dock-toggles">
                <button type="button" class="pr-play-tog${this.assistHighlight ? ' is-on' : ''}" id="pr-play-tog-assist">어시스트</button>
                <button type="button" class="pr-play-tog${this.showDangerBar ? ' is-on' : ''}" id="pr-play-tog-danger" ${!hasAnyCoachModel ? 'disabled' : ''}>방총률 · 위험도</button>
                <button type="button" class="pr-play-tog${this.showTsumogiri ? ' is-on' : ''}" id="pr-play-tog-tsumogiri" title="버림패 쯔모기리·테다시 음영 구분 켜기/끄기">쯔·테 구분</button>
                <button type="button" class="pr-play-tog${this.visualMode === 'motion' ? ' is-on' : ''}" id="pr-play-tog-motion" title="타패 곡선 이동·손패 정렬 모션 켜기/끄기">모션</button>
                <button type="button" class="pr-play-tog${this.tilt3d ? ' is-on' : ''}" id="pr-play-tog-tilt3d" title="3D 모드 켜기/끄기">3D 모드</button>
                ${
                  this.hasFinePointerDevice()
                    ? `<button type="button" class="pr-play-tog${this.rightClickQuickAction ? ' is-on' : ''}" id="pr-play-tog-rc-quick" title="우클릭으로 쯔모기리 · 후로 패스">우클릭 쯔모·패스</button>`
                    : ''
                }
                ${
                  this.isTouchCapableDevice()
                    ? `<button type="button" class="pr-play-tog${this.doubleTapQuickAction ? ' is-on' : ''}" id="pr-play-tog-dt-quick" title="탁자 빈 곳 더블탭으로 쯔모기리 · 후로 패스">더블탭 쯔모·패스</button>`
                    : ''
                }
              </div>
              ${(() => {
                const eyedropperSvg = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>`;
                const resetColorSvg = `<svg class="pr-eyedropper-svg" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
                const isDefaultColors = this.isDefaultColorPrefs();
                const matPickVal = this.customMatColor || resolveMatTheme(this.tableMatTheme).swatch;
                const surPickVal =
                  this.customSurroundColor ||
                  resolve2DTableSurround({
                    matTheme: this.tableMatTheme,
                    customMatColor: this.getActiveCustomMatImage() ? '' : this.customMatColor,
                    imageDominantColor: this.getActiveCustomMatImage() ? this.customMatImageAvgColor : '',
                    darkTheme: document.documentElement.dataset.theme === 'dark',
                  }).swatch;
                const backPickVal = this.customTileBackColor || resolveTileBackTheme(this.tileBackTheme).swatch;
                return `
              <div class="pr-play-dock-row">
                <span>탁자</span>
                <div class="pr-play-swatches is-compact">
                  ${(Object.keys(TABLE_MAT_THEMES) as TableMatThemeId[])
                    .map((id) => {
                      const m = TABLE_MAT_THEMES[id];
                      const on = !this.customMatColor && !this.getActiveCustomMatImage() && this.tableMatTheme === id;
                      return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-play-mat-theme="${id}" title="${esc(m.label)}" aria-label="${esc(m.label)}"><span class="pr-play-swatch-dot" style="background:${m.swatch}"></span></button>`;
                    })
                    .join('')}
                  <label class="pr-play-swatch is-eyedropper${this.customMatColor && !this.getActiveCustomMatImage() ? ' is-active' : ''}" title="직접 색상 선택">
                    <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-mat-color="1" value="${esc(matPickVal)}" />
                    ${this.customMatColor && !this.getActiveCustomMatImage() ? `<span class="pr-play-swatch-dot" style="background:${esc(matPickVal)}"></span>` : ''}
                    ${eyedropperSvg}
                  </label>
                  ${this.customMatLibrary
                    .slice(0, 3)
                    .map((it) => {
                      const isOn = this.useCustomMatImage && this.activeCustomMatId === it.id;
                      return `<button type="button" class="pr-play-swatch is-dot-only${isOn ? ' is-active' : ''}" data-play-pick-mat-img="${esc(it.id)}" title="${esc(it.name)}"><span class="pr-play-swatch-dot is-img-thumb" style="background-image:url('${esc(it.dataUrl)}')"></span></button>`;
                    })
                    .join('')}
                  <label class="pr-play-swatch is-mini-btn" title="새 탁자 이미지 등록">
                    <input type="file" accept="image/*" class="pr-play-file-input" data-play-custom-mat-img="1" />
                    <span>+IMG</span>
                  </label>
                  <button type="button" class="pr-play-swatch is-mini-btn" data-play-manage-mat-img="1" title="저장된 탁자 이미지 관리"><span>관리</span></button>
                </div>
              </div>
              <div class="pr-play-dock-row">
                <span>탁자 바깥</span>
                <div class="pr-play-swatches is-compact">
                  <button type="button" class="pr-play-swatch is-mini-btn${!this.customSurroundColor ? ' is-active' : ''}" data-play-surround-auto="1" title="자동 조화"><span>자동</span></button>
                  <label class="pr-play-swatch is-eyedropper${this.customSurroundColor ? ' is-active' : ''}" title="탁자 바깥 색상 직접 선택">
                    <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-surround-color="1" value="${esc(surPickVal)}" />
                    ${this.customSurroundColor ? `<span class="pr-play-swatch-dot" style="background:${esc(surPickVal)}"></span>` : ''}
                    ${eyedropperSvg}
                  </label>
                </div>
              </div>
              <div class="pr-play-dock-row">
                <span>배면</span>
                <div class="pr-play-swatches is-compact">
                  ${(Object.keys(TILE_BACK_THEMES) as TileBackThemeId[])
                    .map((id) => {
                      const tb = TILE_BACK_THEMES[id];
                      const on = !this.customTileBackColor && this.tileBackTheme === id;
                      return `<button type="button" class="pr-play-swatch is-dot-only${on ? ' is-active' : ''}" data-play-tile-back="${id}" title="${esc(tb.label)}" aria-label="${esc(tb.label)}"><span class="pr-play-swatch-dot" style="background:${tb.swatch}"></span></button>`;
                    })
                    .join('')}
                  <label class="pr-play-swatch is-eyedropper${this.customTileBackColor ? ' is-active' : ''}" title="패 배면 색상 직접 선택">
                    <input type="color" class="pr-play-color-input is-hidden-picker" data-play-custom-tile-back="1" value="${esc(backPickVal)}" />
                    ${this.customTileBackColor ? `<span class="pr-play-swatch-dot" style="background:${esc(backPickVal)}"></span>` : ''}
                    ${eyedropperSvg}
                  </label>
                  <button type="button" class="pr-play-swatch is-mini-btn pr-play-color-reset" data-play-reset-colors="1" title="탁자·바깥·배면 색상 선택을 기본값으로 초기화"${isDefaultColors ? ' disabled' : ''}>${resetColorSvg}<span>기본값</span></button>
                </div>
              </div>`;
              })()}
              ${
                hasAnyCoachModel
                  ? `<div class="pr-play-dock-row">
                      <span>실시간 AI</span>
                      <div class="seg">
                        <button type="button" class="seg-btn${this.liveCoachMode === 'off' ? ' active' : ''}" data-live-coach="off">OFF</button>
                        <button type="button" class="seg-btn${this.liveCoachMode === 'after' ? ' active' : ''}" data-live-coach="after">직후</button>
                        <button type="button" class="seg-btn${this.liveCoachMode === 'always' ? ' active' : ''}" data-live-coach="always">상시</button>
                      </div>
                    </div>`
                  : ''
              }
            </section>
          </div>
        </div>
      </div>
    `;

    if (preserved3dCanvas) {
      const ph = document.getElementById('pr-play-3d-canvas');
      if (ph && ph !== preserved3dCanvas) ph.replaceWith(preserved3dCanvas);
    }

    this.attachBoardScaler();
    this.flushPendingFlight();
    this.flushPendingFlip();
    this.positionHoraFxOnTile();

    // Always hydrate high-res borderless SVG hand tiles in BOTH 2D and 3D modes
    preloadAll3DTileTextures();
    this.container
      .querySelectorAll<HTMLImageElement>('.pr-play-self-tiles img.mj-tile-img[data-tile-code]')
      .forEach((imgEl) => {
        const code = imgEl.dataset.tileCode || '';
        if (!code) return;
        const applyUrl = () => {
          const url = getBorderless3DTileUrl(code);
          if (url && imgEl.isConnected && imgEl.getAttribute('src') !== url) imgEl.src = url;
        };
        const url = getBorderless3DTileUrl(code, applyUrl);
        if (url && imgEl.getAttribute('src') !== url) imgEl.src = url;
      });

    // Sync native lightweight 3D Canvas renderer when 3D mode is ON (0% idle CPU!)
    if (this.tilt3d) {
      const canvasEl = document.getElementById('pr-play-3d-canvas') as HTMLCanvasElement | null;
      if (canvasEl) {
        if (this.table3dCanvasEl !== canvasEl) {
          this.destroyTable3DRenderer();
          this.table3dCanvasEl = canvasEl;
          this.table3dRenderer = new Table3DCanvasRenderer(canvasEl);
        }
        const mapMelds3D = (mList: LiveMeld[], ownerSeat: number): Table3DMeld[] =>
          (mList || []).map((m) => {
            if (m.type === 'ankan') {
              return { type: 'ankan', tiles: m.tiles.slice(0, 4) };
            }
            const called = m.called || m.tiles[0];
            let cons: string[];
            if (m.consumed?.length) {
              cons = [...m.consumed];
            } else {
              const rem = [...m.tiles];
              const ci = rem.indexOf(called);
              if (ci >= 0) rem.splice(ci, 1);
              else rem.shift();
              if (m.type === 'kakan' && m.addedTile) {
                const ai = rem.indexOf(m.addedTile);
                if (ai >= 0) rem.splice(ai, 1);
                else if (rem.length > 2) rem.pop();
              }
              cons = rem;
            }
            if (m.type === 'kakan' && cons.length > 2) {
              cons = cons.slice(0, 2);
            }
            const sideIdx = resolveMeldSideIndex(m.type, ownerSeat, m.from, pnum, cons.length);
            const ordered = [...cons];
            const clampedIdx = Math.max(0, Math.min(ordered.length, sideIdx));
            ordered.splice(clampedIdx, 0, called);
            return {
              type: m.type,
              tiles: ordered,
              sideIdx: Math.max(0, Math.min(ordered.length - 1, clampedIdx)),
              kakanTile: m.type === 'kakan' ? m.addedTile || called : undefined,
            };
          });
        const darkTheme = document.documentElement.dataset.theme === 'dark';
        const seats3D: Table3DSeatState[] = seatSlots.map(({ s, deg, isSelf }) => {
          const dir: Table3DSeatState['dir'] = isSelf ? 'bottom' : deg === -90 ? 'right' : deg === 180 ? 'top' : 'left';
          const relWind = (s - g.oya + pnum) % pnum;
          const visRv = (g.rivers[s] || []).filter((r) => !r.called);
          const isRoundEnd = g.phase === 'round_end' || g.phase === 'match_end';
          const isRonTargetSeat =
            isRoundEnd &&
            g.lastSettlement?.kind === 'hora' &&
            Boolean(g.lastSettlement.winners?.some((w) => !w.isTsumo && w.target === s));
          const revState = resolve3DSeatRevealState({
            isRoundEnd,
            revealStage: this.roundRevealStage,
            settlement: g.lastSettlement,
            seat: s,
            hand: g.hands[s] || [],
          });
          return {
            seat: s,
            dir,
            wind: COMPASS_WIND[relWind] ?? '東',
            isDealer: relWind === 0,
            isActiveTurn: g.currentActor === s && g.phase === 'own_turn',
            score: g.scores[s],
            scoreDiff: g.scores[s] - g.scores[h],
            riichi: g.riichi[s],
            river: visRv.map((r, ri) => {
              const isLast = latestDiscardUnclaimed && latestDiscardActor === s && ri === visRv.length - 1;
              const tk = tileKind(r.tile);
              return {
                tile: r.tile,
                tsumogiri: r.tsumogiri,
                riichi: r.riichi,
                isLast,
                isRonGlow: (isLast && callGlowKind === 'ron') || (isRonTargetSeat && ri === visRv.length - 1),
                isCallGlow: isLast && callGlowKind === 'call',
                isSameHi: this.assistHighlight && hiKind >= 0 && tk === hiKind,
                isDoraGlow: this.assistHighlight && (doraKinds.has(tk) || isRedTile(r.tile)),
              };
            }),
            melds: mapMelds3D(g.melds[s] || [], s),
            kitaCount: g.kitaCount[s] || 0,
            concealedCount: (g.hands[s] || []).length,
            hasDrawn: g.phase === 'own_turn' && g.currentActor === s && (g.hands[s] || []).length % 3 === 2,
            tedashiGapIdx: this.tedashiGap && this.tedashiGap.seat === s ? this.tedashiGap.gapIdx : null,
            tedashiSlide: this.table3dSlides.get(s) ?? null,
            meldSlam: this.table3dMeldSlams.get(s) ?? null,
            revealHand: revState.revealHand,
            revealFaceDown: revState.revealFaceDown,
            revealWinTile: revState.revealWinTile,
            revealIsTsumo: revState.revealIsTsumo,
            revealStartedAt: revState.shouldAnimate ? this.table3dRevealStartedAt : undefined,
          };
        });
        const snap3D: Table3DSnapshot = {
          mode: g.mode,
          darkTheme,
          matTheme: this.tableMatTheme,
          customMatColor: this.customMatColor || undefined,
          customMatImage: this.getActiveCustomMatImage() || undefined,
          customMatImageAvgColor: this.getActiveCustomMatImage() ? this.customMatImageAvgColor || undefined : undefined,
          customSurroundColor: this.customSurroundColor || undefined,
          tileBackTheme: this.tileBackTheme,
          customTileBackColor: this.customTileBackColor || undefined,
          matchLenLabel: matchLenTagLabel,
          roundLabel,
          remainingWall: g.remainingWall + (pendingHideDraw ? 1 : 0),
          honba: g.honba,
          kyotaku: g.kyotaku,
          doraIndicators: g.doraIndicators,
          showScoreDiff: this.showScoreDiff || this.centerDiffHovered,
          showTsumogiri: this.showTsumogiri,
          assistHighlight: this.assistHighlight,
          highlightTileKind: this.assistHighlight ? this.hoveredTile : null,
          seats: seats3D,
          flight: this.table3dFlight,
          horaFx: this.roundRevealStage === 'hora_reveal' ? this.table3dHoraFx : null,
          riichiStickAnim: this.table3dRiichiStick,
          impactShakeAt: this.roundRevealStage === 'hora_reveal' ? this.table3dImpactShakeAt : undefined,
        };
        this.lastSnap3D = snap3D;
        this.table3dRenderer?.setSnapshot(snap3D);
        if (!this.table3dCanvasBound.has(canvasEl)) {
          this.table3dCanvasBound.add(canvasEl);
          canvasEl.addEventListener('pointermove', (ev) => {
            if (ev.pointerType !== 'mouse') return;
            const hit = Boolean(this.table3dRenderer?.hitTestCenterBox(ev.clientX, ev.clientY));
            canvasEl.style.cursor = hit ? 'pointer' : '';
            if (hit !== this.centerDiffHovered) {
              this.centerDiffHovered = hit;
              this.syncScoreDiffDisplay();
            }
          });
          canvasEl.addEventListener('pointerleave', () => {
            canvasEl.style.cursor = '';
            if (this.centerDiffHovered) {
              this.centerDiffHovered = false;
              this.syncScoreDiffDisplay();
            }
          });
          canvasEl.addEventListener('click', (ev) => {
            if (this.table3dRenderer?.hitTestCenterBox(ev.clientX, ev.clientY)) {
              this.toggleCenterScoreDiffPin();
            }
          });
        }
      }
    } else {
      this.destroyTable3DRenderer();
    }

    // Unified left auto-toolbar (정·화·후·패·북) & right '?' wait-tiles dock (identical in 2D & 3D!)
    document.getElementById('pr-play-3d-dock-toggle')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.dock3dExpanded = !this.dock3dExpanded;
      this.render();
    });
    const waitDock3d = document.getElementById('pr-play-3d-wait-dock');
    const waitBtn3d = document.getElementById('pr-play-3d-wait-btn');
    if (waitDock3d && waitBtn3d) {
      let holdingWait = false;
      let hoveringWait = false;
      let lingerTimer: number | null = null;
      const clearLinger = () => {
        if (lingerTimer !== null) {
          window.clearTimeout(lingerTimer);
          lingerTimer = null;
        }
      };
      const setWaitOpen = (open: boolean) => {
        waitDock3d.classList.toggle('is-open', open);
        waitBtn3d.classList.toggle('is-on', open);
      };
      const scheduleClose = (delayMs: number) => {
        clearLinger();
        lingerTimer = window.setTimeout(() => {
          lingerTimer = null;
          if (!holdingWait && !hoveringWait) setWaitOpen(false);
        }, delayMs);
      };
      waitBtn3d.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'mouse') {
          hoveringWait = true;
          clearLinger();
          setWaitOpen(true);
        }
      });
      waitBtn3d.addEventListener('pointerleave', (ev) => {
        if (ev.pointerType === 'mouse') {
          hoveringWait = false;
          if (!holdingWait && lingerTimer === null) scheduleClose(120);
        }
      });
      waitBtn3d.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        holdingWait = true;
        clearLinger();
        setWaitOpen(true);
        const release = () => {
          holdingWait = false;
          // Crisp brief linger (~380ms) after click/release so it never feels obstructing!
          scheduleClose(380);
          window.removeEventListener('pointerup', release);
          window.removeEventListener('pointercancel', release);
        };
        window.addEventListener('pointerup', release);
        window.addEventListener('pointercancel', release);
      });
    }
    this.container.querySelectorAll<HTMLButtonElement>('[data-3d-dock]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const act = b.getAttribute('data-3d-dock');
        if (act === 'aimode') {
          this.cycleLiveCoachMode();
          return;
        }
        const animateSortBack = act === 'autosort' && !this.autoSort;
        const beforeSortRects = animateSortBack ? this.captureSelfHandRects() : null;
        if (act === 'autosort') this.setAutoSort(!this.autoSort);
        else if (act === 'autowin') this.autoWin = !this.autoWin;
        else if (act === 'nocall') this.noCall = !this.noCall;
        else if (act === 'autodiscard') this.autoDiscard = !this.autoDiscard;
        else if (act === 'autokita') this.autoKita = !this.autoKita;
        this.render();
        if (beforeSortRects) {
          this.animateSelfHandFlipGlide(beforeSortRects, { durationMs: 360, staggerMs: 12, liftArc: true });
        }
        if (
          (act === 'autodiscard' && this.autoDiscard) ||
          (act === 'autokita' && this.autoKita) ||
          (act === 'autowin' && this.autoWin)
        ) {
          if (this.game?.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
            void this.driveGameLoop(this.matchToken);
          }
        }
      }),
    );

    document.getElementById('pr-play-reveal-skip')?.addEventListener('click', () => {
      // 450ms grace period so a late tap right when Hora triggers doesn't instantly skip the winning hand reveal!
      if (performance.now() - this.table3dRevealStartedAt < 450) return;
      this.skipRevealResolve?.();
    });

    // Right-click shortcut on tabletop: cancel selection, or Pass/Tsumogiri when enabled
    this.container.querySelector('.pr-play-stage')?.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (this.riichiSelectMode || this.callPickerKind || this.selectedHandIdx !== null) {
        this.riichiSelectMode = false;
        this.callPickerKind = null;
        this.selectedHandIdx = null;
        this.render();
        return;
      }
      if (!this.rightClickQuickAction) return;
      if (isHumanReact) {
        const pass = humanLegal.find((a) => a.kind === 'pass');
        if (pass) void this.handleHumanAction(pass);
        return;
      }
      if (isHumanOwnTurn && drawn !== null && drawnIdx >= 0) {
        const tsumogiriAct = humanLegal.find((a) => a.kind === 'discard' && a.tile === drawn);
        if (tsumogiriAct) {
          void this.handleHumanAction({ ...tsumogiriAct, tsumogiri: true });
        }
      }
    });

    // Touch double-tap shortcut on empty tabletop: Pass during reaction or Tsumogiri during own turn
    if (this.doubleTapQuickAction) {
      this.container.querySelector('.pr-play-stage')?.addEventListener('pointerup', (ev) => {
        const pe = ev as PointerEvent;
        if (pe.pointerType === 'mouse' || pe.button !== 0) return;
        const target = pe.target as HTMLElement | null;
        if (
          target?.closest(
            'button, a, input, label, select, .pr-play-hand-btn, .rv-center-box, .pr-play-action-tray, .pr-play-3d-dock, .pr-play-3d-wait-dock, .pr-play-dock, .pr-play-left-ctrl-wrap, .pr-play-min-strip, .rv-table-head, .pr-play-dialog, .pr-play-memo-dialog',
          )
        ) {
          this.lastBoardTapAt = 0;
          return;
        }
        const now = performance.now();
        const dt = now - this.lastBoardTapAt;
        const dist = Math.hypot(pe.clientX - this.lastBoardTapX, pe.clientY - this.lastBoardTapY);
        if (dt > 0 && dt < 340 && dist < 48) {
          this.lastBoardTapAt = 0;
          if (this.riichiSelectMode || this.callPickerKind) return;
          if (isHumanReact) {
            const pass = humanLegal.find((a) => a.kind === 'pass');
            if (pass) void this.handleHumanAction(pass);
            return;
          }
          if (isHumanOwnTurn && drawn !== null && drawnIdx >= 0) {
            const tsumogiriAct = humanLegal.find((a) => a.kind === 'discard' && a.tile === drawn);
            if (tsumogiriAct) {
              void this.handleHumanAction({ ...tsumogiriAct, tsumogiri: true });
            }
          }
        } else {
          this.lastBoardTapAt = now;
          this.lastBoardTapX = pe.clientX;
          this.lastBoardTapY = pe.clientY;
        }
      });
    }

    // Bind table controls
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-toggle-uimode]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.uiMinimal = !this.uiMinimal;
        if (!this.uiMinimal && !this.isFullscreen && this.volPopoverOpen) {
          this.volPopoverOpen = false;
          this.detachVolPopoverDocListener();
        }
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-toggle-3d]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.tilt3d = !this.tilt3d;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mat-theme]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playMatTheme as TableMatThemeId;
        if (id && id in TABLE_MAT_THEMES) {
          this.tableMatTheme = id;
          this.customMatColor = '';
          this.setUseCustomMatImage(false);
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-mat-color]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customMatColor = inp.value;
        this.setUseCustomMatImage(false);
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pick-mat-img]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playPickMatImg || '';
        const found = this.customMatLibrary.find((x) => x.id === id) || null;
        if (!found) return;
        this.applyCustomMatLibraryItem(found);
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-manage-mat-img]').forEach((b) =>
      b.addEventListener('click', () => {
        void openCustomMatLibraryModal({
          activeId: this.useCustomMatImage ? this.activeCustomMatId : '',
          onLibraryChange: (allItems) => {
            this.customMatLibrary = allItems;
            if (this.container) this.render();
          },
          onSelect: (item, allItems) => {
            this.customMatLibrary = allItems;
            this.applyCustomMatLibraryItem(item);
            if (this.container) this.render();
          },
        });
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-mat-img]').forEach((inp) =>
      inp.addEventListener('change', async () => {
        const f = inp.files?.[0];
        if (!f) return;
        try {
          const url = await openMatImageCropperModal(f);
          if (!url) return;
          const avg = await extractImageDominantColor(url);
          const baseName = f.name.replace(/\.[^.]+$/, '').trim() || '내 탁자 이미지';
          const added = await addCustomMatImage({ name: baseName, dataUrl: url, avgColor: avg });
          this.customMatLibrary = await listCustomMatImages();
          this.applyCustomMatLibraryItem(added);
          this.render();
        } catch {
          this.cb.showToast('탁자 이미지를 불러오지 못했습니다.');
        } finally {
          inp.value = '';
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-surround-auto]').forEach((b) =>
      b.addEventListener('click', () => {
        this.customSurroundColor = '';
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-surround-color]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customSurroundColor = inp.value;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-tile-back]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.playTileBack as TileBackThemeId;
        if (id && id in TILE_BACK_THEMES) {
          this.tileBackTheme = id;
          this.customTileBackColor = '';
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-custom-tile-back]').forEach((inp) =>
      inp.addEventListener('input', () => {
        this.customTileBackColor = inp.value;
        this.saveLobbyPrefs();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-reset-colors]').forEach((b) =>
      b.addEventListener('click', () => {
        this.resetColorPrefs();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-fs-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.setFullscreen(!this.isFullscreen);
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-immersive-btn]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.setImmersive(!this.isImmersive);
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-feedback-btn]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        document.getElementById('pr-open-feedback-btn')?.click();
      }),
    );
    const centerBox2d = document.getElementById('pr-play-center-box');
    if (centerBox2d) {
      centerBox2d.addEventListener('mouseenter', () => {
        this.centerDiffHovered = true;
        this.syncScoreDiffDisplay();
      });
      centerBox2d.addEventListener('mouseleave', () => {
        this.centerDiffHovered = false;
        this.syncScoreDiffDisplay();
      });
      centerBox2d.addEventListener('click', () => {
        this.toggleCenterScoreDiffPin();
      });
    }
    document.getElementById('pr-play-mob-ctrl-toggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobCtrlOpen = !this.mobCtrlOpen;
      this.render();
    });
    document.getElementById('pr-play-tog-autosort')?.addEventListener('click', () => {
      const animateSortBack = !this.autoSort;
      const beforeSortRects = animateSortBack ? this.captureSelfHandRects() : null;
      this.setAutoSort(!this.autoSort);
      this.render();
      if (beforeSortRects) {
        this.animateSelfHandFlipGlide(beforeSortRects, { durationMs: 360, staggerMs: 12, liftArc: true });
      }
    });
    document.getElementById('pr-play-tog-autowin')?.addEventListener('click', () => {
      this.autoWin = !this.autoWin;
      this.render();
    });
    document.getElementById('pr-play-tog-nocall')?.addEventListener('click', () => {
      this.noCall = !this.noCall;
      this.render();
    });
    document.getElementById('pr-play-tog-autodiscard')?.addEventListener('click', () => {
      this.autoDiscard = !this.autoDiscard;
      this.render();
      if (this.autoDiscard && this.game?.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
        void this.driveGameLoop(this.matchToken);
      }
    });
    document.getElementById('pr-play-tog-tsumogiri-mob')?.addEventListener('click', () => {
      this.showTsumogiri = !this.showTsumogiri;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-motion-mob')?.addEventListener('click', () => {
      this.visualMode = this.visualMode === 'motion' ? 'classic' : 'motion';
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-tilt3d-mob')?.addEventListener('click', () => {
      this.tilt3d = !this.tilt3d;
      this.saveLobbyPrefs();
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-toggle-ai-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.cycleLiveCoachMode();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-toggle-danger-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.showDangerBar = !this.showDangerBar;
        this.saveLobbyPrefs();
        this.render();
        if (this.showDangerBar) {
          void this.refreshHumanCoach(this.matchToken);
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-undo-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.undoLastDecision();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-bm-btn]').forEach((b) => {
      let pressTimer: number | null = null;
      let longTriggered = false;
      const clearT = () => {
        if (pressTimer !== null) {
          window.clearTimeout(pressTimer);
          pressTimer = null;
        }
      };
      b.addEventListener('pointerdown', () => {
        longTriggered = false;
        clearT();
        pressTimer = window.setTimeout(() => {
          longTriggered = true;
          pressTimer = null;
          this.saveLivePositionBookmark(true);
        }, 450);
      });
      b.addEventListener('pointerup', clearT);
      b.addEventListener('pointerleave', clearT);
      b.addEventListener('pointercancel', clearT);
      b.addEventListener('click', () => {
        if (longTriggered) {
          longTriggered = false;
          return;
        }
        this.saveLivePositionBookmark(false);
      });
    });
    document.getElementById('pr-play-bm-open-memo')?.addEventListener('click', () => {
      this.openMemoSheetForLastBookmark();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-memo-tag]').forEach((b) =>
      b.addEventListener('click', () => {
        const tg = b.dataset.playMemoTag || '';
        if (!tg) return;
        if (this.activeMemoTags.has(tg)) this.activeMemoTags.delete(tg);
        else this.activeMemoTags.add(tg);
        b.classList.toggle('is-active', this.activeMemoTags.has(tg));
      }),
    );
    const memoTa = document.getElementById('pr-play-memo-input') as HTMLTextAreaElement | null;
    memoTa?.addEventListener('input', () => {
      this.activeMemoText = memoTa.value;
    });
    document.getElementById('pr-play-memo-save')?.addEventListener('click', () => {
      this.saveMemoAndResume();
    });
    document.getElementById('pr-play-memo-cancel')?.addEventListener('click', () => {
      this.closeMemoSheet(true);
    });
    document.getElementById('pr-play-memo-cancel-2')?.addEventListener('click', () => {
      this.closeMemoSheet(true);
    });
    document.getElementById('pr-play-guide-start')?.addEventListener('click', () => {
      this.closeFirstRunGuide(true);
    });
    document.getElementById('pr-play-guide-close')?.addEventListener('click', () => {
      this.closeFirstRunGuide(true);
    });
    document.getElementById('pr-play-guide-backdrop')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) this.closeFirstRunGuide(true);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-guide-coach]').forEach((b) =>
      b.addEventListener('click', () => {
        const m = b.dataset.guideCoach as LiveCoachMode;
        if (m === 'off' || m === 'after' || m === 'always') {
          this.liveCoachMode = m;
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-guide-view]').forEach((b) =>
      b.addEventListener('click', () => {
        const next3d = b.dataset.guideView === '3d';
        if (this.tilt3d !== next3d) {
          this.tilt3d = next3d;
          this.saveLobbyPrefs();
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-vol-pop-btn]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.volPopoverOpen = !this.volPopoverOpen;
        this.render();
      }),
    );
    if (this.volPopoverOpen && (this.uiMinimal || this.isFullscreen)) {
      this.attachVolPopoverDocListener();
    } else {
      this.detachVolPopoverDocListener();
    }
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-master]').forEach((b) =>
      b.addEventListener('click', () => {
        playAudio.toggleMasterMute();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-all]').forEach((b) =>
      b.addEventListener('click', () => {
        playAudio.toggleAllMute();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-sfx]').forEach((b) =>
      b.addEventListener('click', () => {
        playAudio.toggleSfxMute();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mute-voice]').forEach((b) =>
      b.addEventListener('click', () => {
        playAudio.toggleVoiceMute();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-master-slider]').forEach((sl) =>
      sl.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Number(sl.value) || 0));
        playAudio.setMasterVolume(pct / 100);
        this.syncAudioUiState();
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-sfx-slider]').forEach((sl) =>
      sl.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Number(sl.value) || 0));
        playAudio.setSfxVolume(pct / 100);
        this.syncAudioUiState();
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-voice-slider]').forEach((sl) =>
      sl.addEventListener('input', () => {
        const pct = Math.max(0, Math.min(100, Number(sl.value) || 0));
        playAudio.setVoiceVolume(pct / 100);
        this.syncAudioUiState();
      }),
    );
    document.getElementById('pr-play-tog-assist')?.addEventListener('click', () => {
      this.assistHighlight = !this.assistHighlight;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-danger')?.addEventListener('click', () => {
      this.showDangerBar = !this.showDangerBar;
      this.saveLobbyPrefs();
      this.render();
      if (this.showDangerBar) {
        void this.refreshHumanCoach(this.matchToken);
      }
    });
    document.getElementById('pr-play-tog-tsumogiri')?.addEventListener('click', () => {
      this.showTsumogiri = !this.showTsumogiri;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-motion')?.addEventListener('click', () => {
      this.visualMode = this.visualMode === 'motion' ? 'classic' : 'motion';
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-tilt3d')?.addEventListener('click', () => {
      this.tilt3d = !this.tilt3d;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-rc-quick')?.addEventListener('click', () => {
      this.rightClickQuickAction = !this.rightClickQuickAction;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-dt-quick')?.addEventListener('click', () => {
      this.doubleTapQuickAction = !this.doubleTapQuickAction;
      this.saveLobbyPrefs();
      this.render();
    });
    this.bindAudioMixerEvents();
    this.container.querySelectorAll<HTMLButtonElement>('[data-live-pace]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiPace = b.dataset.livePace as AiPaceMode;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-live-coach]').forEach((b) =>
      b.addEventListener('click', () => {
        this.liveCoachMode = b.dataset.liveCoach as LiveCoachMode;
        if (this.liveCoachMode !== 'after') {
          this.clearCoachFlash();
        }
        this.saveLobbyPrefs();
        this.render();
        if (this.liveCoachMode !== 'off') {
          void this.refreshHumanCoach(this.matchToken);
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-review-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.openCurrentMatchForReview({ midGame: g.phase !== 'match_end' });
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-edit-board-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        if (!this.cb.onOpenInEditor || !g.roundEvents.length) return;
        this.persistActiveCheckpoint();
        const seatNames = g.seatConfigs.map((c) => c.name);
        const rType: 1 | 2 | 3 = this.matchLength === 'single' ? 1 : this.matchLength === 'east' ? 2 : 3;
        const pnumCur = g.mode === '3p' ? 3 : 4;
        const windKo = ['동', '남', '서', '북'][Math.floor(g.roundNo / pnumCur) % 4] ?? '동';
        const kyokuNo = (g.roundNo % pnumCur) + 1;
        this.cb.onOpenInEditor({
          mode: g.mode,
          roundType: rType,
          events: g.roundEvents.map((e) => ({ ...e })),
          stepIdx: g.roundEvents.length,
          heroSeat: this.humanSeat,
          seatNames,
          sourceLabel: `AI 대국 · ${windKo}${kyokuNo}국${g.honba > 0 ? ` ${g.honba}본장` : ''}`,
        });
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-quit-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        const goBackViewer = this.returnToViewerAfterPlayOn;
        this.destroyMatch();
        if (goBackViewer && this.cb.onReturnToViewerFromPlayOn) {
          this.returnToViewerAfterPlayOn = false;
          this.cb.onReturnToViewerFromPlayOn();
        } else {
          this.render();
        }
      }),
    );
    const tenpaiQBtn = document.getElementById('pr-play-tenpai-q-btn');
    if (tenpaiQBtn) {
      let holding2dWait = false;
      const set2dWait = (open: boolean) => {
        this.tenpaiHelpOpen = open;
        tenpaiQBtn.classList.toggle('is-on', open);
        updateWaitTray(this.hoveredTile);
      };
      tenpaiQBtn.addEventListener('pointerenter', (ev) => {
        if (ev.pointerType === 'mouse') set2dWait(true);
      });
      tenpaiQBtn.addEventListener('pointerleave', (ev) => {
        if (ev.pointerType === 'mouse' && !holding2dWait) set2dWait(false);
      });
      tenpaiQBtn.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        holding2dWait = true;
        set2dWait(true);
        const release = () => {
          holding2dWait = false;
          set2dWait(false);
          window.removeEventListener('pointerup', release);
          window.removeEventListener('pointercancel', release);
        };
        window.addEventListener('pointerup', release);
        window.addEventListener('pointercancel', release);
      });
    }

    // Hand tile interactions (hover same-tile highlight in BOTH 2D DOM & 3D Canvas + wait count preview + 1-tap / 2-tap discard)
    const updateSameHighlight = (kind: number, tileCode: string | null = null) => {
      if (!this.assistHighlight || !this.container) return;
      this.container.querySelectorAll<HTMLElement>('[data-tile-kind]').forEach((el) => {
        el.classList.toggle('is-play-same-hi', kind >= 0 && Number(el.dataset.tileKind) === kind);
      });
      if (this.tilt3d && this.table3dRenderer && this.lastSnap3D) {
        const nextKey = kind >= 0 ? tileCode : null;
        if (this.lastSnap3D.highlightTileKind !== nextKey) {
          this.lastSnap3D.highlightTileKind = nextKey;
          this.table3dRenderer.setSnapshot(this.lastSnap3D);
        }
      }
    };

    const updateWaitTray = (tile: string | null) => {
      const tray = this.container?.querySelector('.pr-play-action-tray');
      const info = isHumanOwnTurn ? (tile ? waitAnalysisMap.get(tile) ?? null : null) : currentWaitAnalysis;
      const waitHtml = isHumanOwnTurn
        ? formatWaitTrayHtml(info)
        : this.tenpaiHelpOpen && currentWaitAnalysis
          ? formatWaitTrayHtml(currentWaitAnalysis, '텐파이')
          : '';
      if (tray) {
        tray.querySelector('.pr-play-wait-pill')?.remove();
        if (waitHtml) {
          const tmp = document.createElement('div');
          tmp.innerHTML = waitHtml;
          if (tmp.firstElementChild) tray.prepend(tmp.firstElementChild);
        }
      }
      // Keep the unified right '?' wait dock visible ONLY when tenpai waits exist!
      const waitDock = document.getElementById('pr-play-3d-wait-dock');
      const waitPop = document.getElementById('pr-play-3d-wait-pop');
      const waitBtn = document.getElementById('pr-play-3d-wait-btn');
      if (waitDock && waitPop && waitBtn) {
        const dockInfo = resolveTenpaiWaitDockInfo({
          isHumanOwnTurn,
          activeTileHint: tile,
          drawnTile: drawn,
          waitAnalysisMap,
          currentWaitAnalysis,
        });
        const hasW = Boolean(dockInfo && dockInfo.waits.length > 0);
        waitDock.classList.toggle('hidden', !hasW);
        if (!hasW) waitDock.classList.remove('is-open');
        waitBtn.classList.toggle('is-ready', hasW);
        waitPop.innerHTML = hasW ? formatWaitTrayHtml(dockInfo, '대기패') : '';
      }
    };

    // Clean up any active window pointer gesture from the previous render before replacing DOM
    this.cleanupActiveHandGesture?.();
    this.cleanupActiveHandGesture = null;
    this.activeStagePointers.clear();
    this.deferredCoachRenderPending = false;

    const doubleTap = this.usesDoubleTap();
    const selfTilesWrap = this.container.querySelector<HTMLElement>('.pr-play-self-tiles');
    const stageEl = this.container.querySelector<HTMLElement>('.pr-play-stage');
    if (stageEl) {
      stageEl.addEventListener('pointerdown', (pe) => {
        this.activeStagePointers.add(pe.pointerId);
      });
      const releaseStagePointer = (pe: PointerEvent) => {
        this.activeStagePointers.delete(pe.pointerId);
        if (this.activeStagePointers.size === 0 && this.deferredCoachRenderPending) {
          this.deferredCoachRenderPending = false;
          this.render();
        }
      };
      stageEl.addEventListener('pointerup', releaseStagePointer);
      stageEl.addEventListener('pointercancel', releaseStagePointer);
    }
    const handBtns = Array.from(
      this.container.querySelectorAll<HTMLButtonElement>('[data-play-hand-tile]'),
    );

    const selectHandTileInPlace = (nextIdx: number | null) => {
      this.selectedHandIdx = nextIdx;
      handBtns.forEach((b) => {
        b.classList.toggle('is-selected', nextIdx !== null && Number(b.dataset.playHandIdx) === nextIdx);
      });
      const selTile = nextIdx !== null ? hand[nextIdx] ?? null : null;
      const eff = selTile ?? this.hoveredTile;
      updateSameHighlight(eff ? tileKind(eff) : -1, eff);
      updateWaitTray(eff);
    };

    const executeHandDiscard = (
      tile: string,
      idx: number,
      isDrawnClick: boolean,
      dropRect?: FlightBoxRect,
    ) => {
      // Strict riichi double-check: in riichi only drawn tile may be discarded (tsumogiri).
      if (g.riichi[h] && !isDrawnClick) return;
      if (this.riichiSelectMode) {
        if (g.riichi[h]) return;
        const act = humanLegal.find((a) => a.kind === 'riichi' && a.tile === tile);
        if (act) {
          void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick }, idx, dropRect);
        } else {
          logLiveDiag(
            'warn',
            'human',
            'riichi_discard_miss',
            `tile=${tile} idx=${idx} cands=${[...riichiTiles].join(',')}`,
            this.diagSnap(),
          );
        }
      } else {
        const act = humanLegal.find((a) => a.kind === 'discard' && a.tile === tile);
        if (act) void this.handleHumanAction({ ...act, tsumogiri: g.riichi[h] ? true : isDrawnClick }, idx, dropRect);
      }
    };

    const setHoverTile = (tile: string | null) => {
      if (this.hoveredTile === tile) return;
      this.hoveredTile = tile;
      const eff = tile ?? (this.selectedHandIdx !== null ? hand[this.selectedHandIdx] ?? null : null);
      updateSameHighlight(eff ? tileKind(eff) : -1, eff);
      updateWaitTray(eff);
    };

    // Smooth 60fps pointer controller:
    //  - Hover / scrub ("드르륵") across own hand highlights matching table tiles EVEN during opponents' turns
    //  - Drag UPWARD onto table -> smooth drag-and-drop discard (with strict riichi lock!)
    //  - Drag HORIZONTALLY when autoSort is OFF -> smooth 60fps manual reorder (수동 리패)
    let suppressClickUntil = 0;

    if (selfTilesWrap) {
      selfTilesWrap.addEventListener('mouseleave', () => {
        setHoverTile(null);
      });
    }

    handBtns.forEach((btn) => {
      const tile = btn.dataset.playHandTile!;
      const idx = Number(btn.dataset.playHandIdx);
      const canClick = btn.dataset.playCanClick === '1';
      const isDrawnTile = btn.dataset.playIsDrawn === '1';
      const canReorder = btn.dataset.playCanReorder === '1';

      btn.addEventListener('pointerenter', () => {
        setHoverTile(tile);
      });

      btn.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0 && downEv.pointerType === 'mouse') return;
        this.cleanupActiveHandGesture?.();
        setHoverTile(tile);
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const pointerId = downEv.pointerId;
        // Larger tap slop for touch/pen so normal thumb micro-jitter on 360px mobile screens NEVER cancels a tap!
        const tapSlop = downEv.pointerType === 'mouse' ? 6 : 14;

        const concealedBtns = handBtns.filter((b) => b.dataset.playCanReorder === '1');
        const reorderStartIdx = concealedBtns.indexOf(btn);
        const rects = concealedBtns.map((b) => b.getBoundingClientRect());
        const btnRect = btn.getBoundingClientRect();
        const tileH = Math.max(44, btnRect.height);
        const stepW =
          rects.length >= 2
            ? Math.max(18, rects[1].left - rects[0].left)
            : Math.max(18, btnRect.width + 2);
        const minReorderDx = reorderStartIdx >= 0 ? -(reorderStartIdx * stepW) - stepW * 0.25 : -400;
        const maxReorderDx =
          reorderStartIdx >= 0 ? (concealedBtns.length - 1 - reorderStartIdx) * stepW + stepW * 0.25 : 400;

        let mode: 'idle' | 'scrub' | 'reorder' | 'discard' = 'idle';
        let targetReorderIdx = reorderStartIdx;
        let lastDx = 0;
        let lastDy = 0;
        let prevDx = 0;
        let rafId = 0;
        const DISCARD_ENTER_Y = -Math.max(28, Math.round(tileH * 0.34));
        const DISCARD_COMMIT_Y = -Math.max(54, Math.round(tileH * 0.68));
        const dragHintEl = document.getElementById('pr-play-drag-hint');

        const clearSiblingShifts = () => {
          for (const b of concealedBtns) {
            if (b !== btn) {
              b.style.transform = '';
              b.classList.remove('is-reorder-shift');
            }
          }
        };

        const applyFrame = () => {
          rafId = 0;
          const velTilt = Math.max(-4, Math.min(4, (lastDx - prevDx) * 0.22));
          prevDx = lastDx;
          if (mode === 'discard') {
            btn.style.transform = `translate3d(${lastDx}px, ${lastDy}px, 0) scale(1.09) rotate(${(velTilt * 0.65).toFixed(2)}deg)`;
            const ready = lastDy <= DISCARD_COMMIT_Y;
            btn.classList.toggle('is-drag-discard-ready', ready);
            stageEl?.classList.toggle('is-drag-drop-active', ready);
            dragHintEl?.classList.toggle('is-visible', ready);
          } else if (mode === 'reorder') {
            const clampedDx = Math.max(minReorderDx, Math.min(maxReorderDx, lastDx));
            btn.style.transform = `translate3d(${clampedDx}px, -10px, 0) scale(1.06) rotate(${velTilt.toFixed(2)}deg)`;
            btn.classList.remove('is-drag-discard-ready');
            stageEl?.classList.remove('is-drag-drop-active');
            dragHintEl?.classList.remove('is-visible');
            // Exact midpoint hit-testing against sibling slots for silky-clean manual reorder
            const dragCenterX = btnRect.left + btnRect.width * 0.5 + clampedDx;
            let bestIdx = reorderStartIdx;
            if (rects.length > 0) {
              bestIdx = 0;
              for (let i = 0; i < rects.length; i++) {
                const midX = rects[i].left + rects[i].width * 0.5;
                if (dragCenterX > midX) bestIdx = i;
              }
              if (dragCenterX < rects[0].left + rects[0].width * 0.5) bestIdx = 0;
            }
            const clamped = Math.max(0, Math.min(concealedBtns.length - 1, bestIdx));
            targetReorderIdx = clamped;
            for (let i = 0; i < concealedBtns.length; i++) {
              const sib = concealedBtns[i];
              if (sib === btn) continue;
              sib.classList.add('is-reorder-shift');
              if (clamped > reorderStartIdx && i > reorderStartIdx && i <= clamped) {
                sib.style.transform = `translate3d(${-stepW}px, 0, 0)`;
              } else if (clamped < reorderStartIdx && i >= clamped && i < reorderStartIdx) {
                sib.style.transform = `translate3d(${stepW}px, 0, 0)`;
              } else {
                sib.style.transform = '';
              }
            }
          }
        };

        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return;
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          lastDx = dx;
          lastDy = dy;

          if (mode === 'idle') {
            const dist = Math.hypot(dx, dy);
            if (dist < tapSlop) return;
            if (canClick && dy <= DISCARD_ENTER_Y && Math.abs(dy) >= Math.abs(dx) * 0.72) {
              mode = 'discard';
              btn.classList.add('is-dragging');
            } else if (canReorder && reorderStartIdx >= 0 && Math.abs(dx) >= Math.abs(dy) * 0.55) {
              mode = 'reorder';
              btn.classList.add('is-dragging');
            } else if (canClick && dy <= -Math.max(18, tapSlop + 4) && !canReorder) {
              mode = 'discard';
              btn.classList.add('is-dragging');
            } else {
              mode = 'scrub';
            }
          }

          if (mode === 'scrub') {
            const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>(
              '[data-play-hand-tile]',
            );
            setHoverTile(el?.dataset.playHandTile ?? null);
            return;
          }

          // Allow fluid switching between horizontal reorder and upward drag-discard
          if (mode === 'reorder' && canClick && dy <= DISCARD_COMMIT_Y) {
            mode = 'discard';
            clearSiblingShifts();
            targetReorderIdx = reorderStartIdx;
          } else if (mode === 'discard' && canReorder && reorderStartIdx >= 0 && dy > DISCARD_ENTER_Y + 12) {
            mode = 'reorder';
            btn.classList.remove('is-drag-discard-ready');
            stageEl?.classList.remove('is-drag-drop-active');
            dragHintEl?.classList.remove('is-visible');
          }

          if (!rafId) rafId = window.requestAnimationFrame(applyFrame);
        };

        const detachGesture = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (this.cleanupActiveHandGesture === detachGesture) {
            this.cleanupActiveHandGesture = null;
          }
        };

        const finish = (ev: PointerEvent, cancelled: boolean) => {
          if (ev.pointerId !== pointerId) return;
          detachGesture();
          stageEl?.classList.remove('is-drag-drop-active');
          btn.classList.remove('is-drag-discard-ready');
          dragHintEl?.classList.remove('is-visible');

          const endedOnSameBtn =
            !cancelled &&
            mode === 'scrub' &&
            Math.hypot(ev.clientX - startX, ev.clientY - startY) < 28 &&
            document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-play-hand-tile]') === btn;
          if (mode !== 'idle' && !endedOnSameBtn) {
            suppressClickUntil = performance.now() + 320;
          }

          if (mode === 'discard') {
            if (!cancelled && canClick && lastDy <= DISCARD_COMMIT_Y) {
              // Capture exact dropped fingertip coordinates BEFORE resetting transform!
              const dr = btn.getBoundingClientRect();
              const dropRect: FlightBoxRect = {
                left: dr.left,
                top: dr.top,
                width: dr.width,
                height: dr.height,
              };
              btn.classList.remove('is-dragging');
              btn.style.transform = '';
              executeHandDiscard(tile, idx, isDrawnTile, dropRect);
            } else {
              btn.classList.remove('is-dragging');
              btn.classList.add('is-drag-snapback');
              btn.style.transform = '';
              setTimeout(() => btn.classList.remove('is-drag-snapback'), 180);
            }
          } else if (mode === 'reorder') {
            const didMove =
              !cancelled &&
              reorderStartIdx >= 0 &&
              targetReorderIdx >= 0 &&
              targetReorderIdx !== reorderStartIdx &&
              targetReorderIdx < this.manualHandOrder.length;
            if (didMove) {
              // Capture exact live fingertip & shifted-neighbor positions BEFORE re-rendering!
              const beforeReorder = this.captureSelfHandRects();
              const movedKey = btn.getAttribute('data-play-hand-key');
              btn.classList.remove('is-dragging');
              clearSiblingShifts();
              btn.style.transform = '';
              const [moved] = this.manualHandOrder.splice(reorderStartIdx, 1);
              this.manualHandOrder.splice(targetReorderIdx, 0, moved);
              this.render();
              this.animateSelfHandFlipGlide(beforeReorder, { durationMs: 250, movedKey });
            } else {
              btn.classList.remove('is-dragging');
              clearSiblingShifts();
              btn.classList.add('is-drag-snapback');
              btn.style.transform = '';
              setTimeout(() => btn.classList.remove('is-drag-snapback'), 230);
            }
          } else if (mode === 'scrub') {
            if (ev.pointerType !== 'mouse') setHoverTile(null);
          }
        };

        const onUp = (ev: PointerEvent) => finish(ev, false);
        const onCancel = (ev: PointerEvent) => finish(ev, true);
        this.cleanupActiveHandGesture = detachGesture;
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });

      btn.addEventListener('click', () => {
        if (performance.now() < suppressClickUntil || !canClick) return;
        if (doubleTap && this.selectedHandIdx !== idx) {
          // 0ms in-place selection toggle (NO full DOM rebuild between Tap 1 and Tap 2!)
          selectHandTileInPlace(idx);
          return;
        }
        executeHandDiscard(tile, idx, isDrawnTile);
      });
    });

    // Special action buttons
    document.getElementById('pr-play-btn-riichi')?.addEventListener('click', () => {
      this.riichiSelectMode = true;
      this.selectedHandIdx = null;
      logLiveDiag(
        'info',
        'human',
        'riichi_select',
        `cands=${[...riichiTiles].join(',')} mode=${this.tilt3d ? '3D' : '2D'}`,
        this.diagSnap(),
      );
      this.render();
    });
    document.getElementById('pr-play-cancel-sub')?.addEventListener('click', () => {
      this.riichiSelectMode = false;
      this.callPickerKind = null;
      this.selectedHandIdx = null;
      this.render();
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pick]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.callPickerKind = btn.dataset.playPick as CallPickerKind;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-exact]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const want = btn.dataset.playExact!;
        const act = humanLegal.find((a) => a.actionStr === want);
        if (act) void this.handleHumanAction(act);
      }),
    );

    // Interactive concentric water-ripple seal click handler (5판 40부 / 최종 순위 뱃지)
    this.container.querySelectorAll<HTMLElement>('[data-ripple-seal]').forEach((sealEl) => {
      const fireRipple = () => {
        sealEl.classList.remove('is-tapped');
        void sealEl.offsetWidth;
        sealEl.classList.add('is-tapped');
        for (const extra of ['', ' is-w2', ' is-w3']) {
          const w = document.createElement('span');
          w.className = `pr-hora-seal-wave${extra}`;
          w.addEventListener('animationend', () => w.remove(), { once: true });
          sealEl.appendChild(w);
        }
      };
      sealEl.addEventListener('click', fireRipple);
      sealEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          fireRipple();
        }
      });
    });

    // Settlement / Match-end buttons
    document.getElementById('pr-play-peek-toggle')?.addEventListener('click', () => {
      this.peekBoardOnSettle = !this.peekBoardOnSettle;
      this.render();
    });
    document.getElementById('pr-play-show-final')?.addEventListener('click', () => {
      this.peekBoardOnSettle = false;
      this.showMatchFinalDialog = true;
      this.render();
    });
    document.getElementById('pr-play-back-last-round')?.addEventListener('click', () => {
      this.showMatchFinalDialog = false;
      this.render();
    });
    document.getElementById('pr-play-next-round')?.addEventListener('click', () => {
      if (!this.game) return;
      this.peekBoardOnSettle = false;
      this.noCall = false;
      this.autoDiscard = false;
      this.tenpaiHelpOpen = false;
      this.undoStack = [];
      this.lastDrawnAnimKey = '';
      this.clearChoreographyState();
      this.game.advanceToNextRound();
      logLiveDiag('info', 'match', 'next_round', undefined, this.diagSnap());
      this.persistActiveCheckpoint();
      this.render();
      void this.driveGameLoop(this.matchToken);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-end-mv]').forEach((b) =>
      b.addEventListener('click', () => {
        const mv = b.dataset.playEndMv || '';
        if (!mv) return;
        if (this.endReviewSelectedVersions.has(mv)) this.endReviewSelectedVersions.delete(mv);
        else this.endReviewSelectedVersions.add(mv);
        this.render();
      }),
    );
    document.getElementById('pr-play-end-pick-core')?.addEventListener('click', () => {
      const optsNow = buildLiveAiOptions(this.cb.getModels(), g.mode);
      this.endReviewSelectedVersions.clear();
      const prism = optsNow.find((o) => o.model.engine === 'prism');
      if (!isNativeApp() && prism) {
        this.endReviewSelectedVersions.add(prism.modelVersion);
      } else {
        const miaiB = optsNow.find((o) => o.model.engine === 'miai' && o.bot === 'B') ?? optsNow.find((o) => o.model.engine === 'miai');
        const pxr = optsNow.find((o) => o.model.engine === 'pxr');
        [miaiB, prism, pxr].forEach((x) => {
          if (x) this.endReviewSelectedVersions.add(x.modelVersion);
        });
        if (this.endReviewSelectedVersions.size === 0 && optsNow[0]) {
          this.endReviewSelectedVersions.add(optsNow[0].modelVersion);
        }
      }
      this.render();
    });
    document.getElementById('pr-play-end-pick-all')?.addEventListener('click', () => {
      const optsNow = buildLiveAiOptions(this.cb.getModels(), g.mode);
      this.endReviewSelectedVersions.clear();
      for (const o of optsNow) this.endReviewSelectedVersions.add(o.modelVersion);
      this.render();
    });
    document.getElementById('pr-play-review-now')?.addEventListener('click', () => {
      const chosenVersions = Array.from(this.endReviewSelectedVersions);
      this.openCurrentMatchForReview({
        midGame: false,
        modelVersions: chosenVersions.length ? chosenVersions : undefined,
        autoStart: chosenVersions.length > 0,
      });
    });
    document.getElementById('pr-play-view-paipu')?.addEventListener('click', () => {
      this.openCurrentMatchInRawViewer();
    });
    document.getElementById('pr-play-save-jsonl')?.addEventListener('click', () => {
      void this.downloadCurrentMjai();
    });
    document.getElementById('pr-play-return-viewer')?.addEventListener('click', () => {
      this.destroyMatch();
      this.returnToViewerAfterPlayOn = false;
      if (this.cb.onReturnToViewerFromPlayOn) {
        this.cb.onReturnToViewerFromPlayOn();
      } else {
        this.render();
      }
    });
    document.getElementById('pr-play-rematch')?.addEventListener('click', () => {
      if (this.returnToViewerAfterPlayOn && this.lastPlayOnOpts) {
        void this.startFromReplayPosition(this.lastPlayOnOpts);
      } else {
        void this.startMatch();
      }
    });
    document.getElementById('pr-play-back-lobby')?.addEventListener('click', () => {
      this.destroyMatch();
      this.render();
    });
  }
}
