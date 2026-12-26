/**
 * Real-time Live AI Match (`AI 대국`) lobby + tabletop UI.
 * Reuses paipu-review's proven Review Viewer tabletop geometry (`.rv-room`,
 * `.rv-table-stage`, `.rv-board` 700x610 pinwheel rivers, `.rv-center-box`,
 * `.rv-self-bar`, `.rv-side-col`) with live trainer & assist overlays.
 */

import type { GameMode, StoredModelMeta } from '../engines/types.ts';
import { isAndroidNativeApp, setNativePlayFullscreen } from '../native/androidBridge.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';
import { LiveAiPool, type HumanCoachEval, type LiveAiOption } from '../play/liveAiPool.ts';
import { getSavedLang, translateDomTree } from './i18n.ts';
import {
  KIND_TO_STR,
  RiichiLiveGame,
  indicatorToDoraTile,
  isRedTile,
  tileKind,
  type LiveLegalAction,
  type LiveMeld,
  type LiveSeatConfig,
  type MatchLength,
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
): string {
  if (tile === 'back') {
    return `<span class="mj-tile-svg ${size} is-back ${extraCls}"${dataAttrs}><span class="mj-back-face"></span></span>`;
  }
  const norm = tileNorm(tile);
  const titleTxt = titleOverride ?? tile;
  return `<span class="mj-tile-svg ${size} ${extraCls}"${dataAttrs} title="${esc(titleTxt)}"><img class="mj-tile-img" src="/portal/tiles/${encodeURIComponent(norm)}.svg" alt="${esc(tile)}" width="45" height="60" decoding="sync" draggable="false" /></span>`;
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
): { hdW: number; mlW: number; compact: boolean } {
  const safeW = Math.max(240, containerWidth);
  let meldUnits = 0;
  for (const m of melds) {
    if (m.type === 'ankan') meldUnits += 4 * 0.78;
    else if (m.type === 'daiminkan') meldUnits += 3 * 0.78 + 1.04;
    else meldUnits += 2 * 0.78 + 1.04;
  }
  if (kitaCount > 0) meldUnits += 1.25;
  const totalUnits = Math.max(1, handCount + meldUnits + (hasDrawn ? 0.22 : 0));

  const isNarrow = safeW <= 560;
  const hPad = isNarrow ? 10 : 16;
  const rowGaps =
    (leftCtrlWidth > 0 ? (isNarrow ? 5 : 8) : 0) +
    (meldUnits > 0 ? (isNarrow ? 5 : 8) : 0) +
    Math.max(0, melds.length - 1) * (isNarrow ? 4 : 6);
  const tileGaps = Math.max(0, handCount - 1) * (isNarrow ? 1 : 2) + melds.length * 2;
  const avail = Math.max(140, safeW - hPad - leftCtrlWidth - rowGaps - tileGaps);
  const capW = Math.max(20, Math.min(58, Math.floor(maxTileWidth)));
  const hdW = Math.max(15, Math.min(capW, Math.floor(avail / totalUnits)));
  const mlW = Math.max(13, Math.min(Math.round(capW * 0.78), Math.round(hdW * 0.78)));
  return { hdW, mlW, compact: hdW <= 28 };
}

export function computeActionButtonProb(
  candidates: ReadonlyArray<{ action: string; prob: number }> | undefined,
  opts: { exact?: string; group?: 'chi' | 'pon' | 'riichi' | 'ankan' | 'kakan' | 'daiminkan' | 'kita' | 'tsumo' | 'ron' | 'pass' },
): { prob: number; isBest: boolean } | null {
  if (!candidates || candidates.length === 0) return null;
  const bestAct = (candidates[0].action || '').trim();
  const isPassStr = (s: string) => s === 'skip' || s === 'pass' || s === 'none';

  const matchesGroup = (raw: string, grp: NonNullable<typeof opts.group>): boolean => {
    const s = raw.trim();
    if (grp === 'pass') return isPassStr(s);
    if (grp === 'tsumo') return s === 'tsumo' || s === 'hora';
    if (grp === 'ron') return s === 'ron' || s === 'hora';
    if (grp === 'riichi') return s === 'riichi' || s.startsWith('riichi:');
    if (grp === 'chi') return s === 'chi' || s.startsWith('chi:');
    if (grp === 'pon') return s === 'pon' || s.startsWith('pon:');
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

export interface ActionVisualContext {
  calledTile?: string;
  calledFrom?: number;
  ownerSeat?: number;
  players?: 3 | 4;
}

export function renderActionVisualHtml(act: string, ctx?: ActionVisualContext): string {
  const s = String(act || '').trim();
  if (!s) return '<span>-</span>';
  if (s === 'skip' || s === 'pass' || s === 'none') return '<span>패스</span>';
  if (s === 'tsumo') return '<span>쯔모</span>';
  if (s === 'ron') return '<span>론</span>';
  if (s === 'kita' || s === 'nukidora') return '<span>북빼기</span>';
  if (s === 'kyushu') return '<span>구종구패</span>';
  if (s === 'riichi') return '<span class="pr-play-act-tag is-riichi">리치</span>';
  if (s.startsWith('riichi:')) {
    const t = s.slice(7);
    return `${renderViewerTile(t, 'sm', '', '', `리치 ${tileNameKo(t)}`)}<span class="pr-play-act-tag is-riichi">리치</span>`;
  }
  const splitTiles = (raw: string) =>
    raw
      .split(/[,\s]+/)
      .map((x) => x.trim())
      .filter((x) => /^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(x));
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
      return `<span class="pr-play-act-meld" title="치">${block}</span>`;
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
      return `<span class="pr-play-act-meld" title="안깡">${block}</span>`;
    }
    return '<span>안깡</span>';
  }
  if (s.startsWith('kakan:')) {
    const ts = splitTiles(s.slice(6));
    const added = ts[0];
    if (added) {
      const block = renderMeldBlockHtml(
        { type: 'kakan', tiles: [added, added, added, added], called: added, addedTile: added, from: kamicha, open: true },
        owner,
        players,
        'sm',
      );
      return `<span class="pr-play-act-meld" title="가깡">${block}</span>`;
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
      return `<span class="pr-play-act-meld" title="깡">${block}</span>`;
    }
    return '<span>깡</span>';
  }
  if (/^(?:5[mps]r|0[mps]|[1-9][mps]|[ESWNPFC])$/.test(s)) {
    return renderViewerTile(s, 'sm', '', '', tileNameKo(s));
  }
  return `<span>${esc(s)}</span>`;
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

export function buildLiveAiOptions(models: StoredModelMeta[], mode: GameMode): LiveAiOption[] {
  const out: LiveAiOption[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    if (m.mode !== mode) continue;
    if (m.engine === 'prism') {
      const key = `${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        model: m,
        label: 'Epsilon Prism',
        shortLabel: 'Epsilon Prism',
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
  return out;
}

export interface LivePlayControllerCallbacks {
  getModels: () => StoredModelMeta[];
  getPlayerName: () => string;
  onGoToModels: () => void;
  onOpenPaipuForReview: (paipu: ParsedPaipu, humanSeat: number) => void;
  showToast: (msg: string) => void;
}

type LiveCoachMode = 'off' | 'after' | 'always';
type AiPaceMode = 'instant' | 'fast' | 'normal';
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

export class LivePlayController {
  private readonly cb: LivePlayControllerCallbacks;
  private container: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;

  // Lobby settings
  private mode: GameMode = '4p';
  private matchLength: MatchLength = 'east';
  private allowWestExtension = true;
  private assignMode: 'random' | 'custom' = 'random';
  private randomBotKeys: [string, string, string] = ['random', 'random', 'random'];
  private customSeatKeys: Record<'shimocha' | 'toimen' | 'kamicha', string> = {
    shimocha: 'random',
    toimen: 'random',
    kamicha: 'random',
  };
  private humanSeatChoice: 'random' | 'east' = 'random';
  private hideOpponentNames = false;

  // Trainer & Assist settings (inspired by miai-trainer, unified across Prism/Miai/PxR)
  private coachModelKey = 'auto';
  private liveCoachMode: LiveCoachMode = 'off';
  private blunderThresholdPct: 1 | 3 | 5 | 10 = 1;
  private aiPace: AiPaceMode = 'normal';
  private discardControl: DiscardControlMode = 'auto';
  private assistHighlight = true; // 도라 강조 · 바닥 동일패 · 대기패 남은 매수
  private showGenbutsu = false; // 리치 현물 초록 밑줄
  private showDangerBar = false; // 손패 하단 상대 방총 위험도 바

  // Active match state
  private game: RiichiLiveGame | null = null;
  private aiPool = new LiveAiPool();
  private coachOptActive: LiveAiOption | null = null;
  private humanSeat = 0;
  private loadingStatus = '';
  private thinkingSeat: number | null = null;
  private riichiSelectMode = false;
  private callPickerKind: 'chi' | 'pon' | 'ankan' | 'kakan' | null = null;
  private autoWin = false;
  private noCall = false;
  private autoDiscard = false;
  private mobCtrlOpen = false;
  private isFullscreen = false;
  private uiMinimal = true;
  private showScoreDiff = false;
  private coachLoading = false;
  private hoveredTile: string | null = null;
  private selectedHandIdx: number | null = null; // for 2-tap discard mode
  private currentCoachEval: HumanCoachEval | null = null;
  private lastCoachFeedback: LastCoachFeedback | null = null;
  private coachJudged = 0;
  private coachMatches = 0;
  private coachBlunders = 0;
  private matchToken = 0;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeHandler: (() => void) | null = null;
  private fsChangeHandler: (() => void) | null = null;

  constructor(cb: LivePlayControllerCallbacks) {
    this.cb = cb;
  }

  mount(el: HTMLElement): void {
    this.container = el;
    this.syncPoolDefaults();
    this.attachKeyHandler();
    this.attachFullscreenListener();
    this.render();
  }

  unmount(): void {
    if (this.isFullscreen) {
      this.setFullscreen(false, true);
    }
    this.detachKeyHandler();
    this.detachFullscreenListener();
    this.disconnectBoardScaler();
    this.container = null;
  }

  destroyMatch(): void {
    if (this.isFullscreen) {
      this.setFullscreen(false, true);
    }
    this.matchToken++;
    this.aiPool.close();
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
    this.lastCoachFeedback = null;
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;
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
      window.setTimeout(() => this.attachBoardScaler(), 180);
    }
  }

  private usesDoubleTap(): boolean {
    if (this.discardControl === 'double') return true;
    if (this.discardControl === 'single') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  }

  private attachKeyHandler(): void {
    this.detachKeyHandler();
    this.keyHandler = (e: KeyboardEvent) => {
      if (!this.game || !this.container) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const legal = this.game.getLegalActions(this.humanSeat);
      if (!legal.length) return;
      if (e.code === 'Space') {
        const pass = legal.find((a) => a.kind === 'pass');
        if (pass) {
          e.preventDefault();
          void this.handleHumanAction(pass);
        }
      } else if (e.key === 'Escape') {
        if (this.riichiSelectMode || this.callPickerKind || this.selectedHandIdx !== null) {
          this.riichiSelectMode = false;
          this.callPickerKind = null;
          this.selectedHandIdx = null;
          this.render();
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

  private attachBoardScaler(): void {
    this.disconnectBoardScaler();
    const outer = document.getElementById('pr-play-board-outer');
    const board = outer?.querySelector<HTMLElement>('.rv-board');
    const selfBar = document.getElementById('pr-play-self-bar');
    const g = this.game;
    const h = this.humanSeat;
    const update = () => {
      if (outer && board) {
        const w = outer.clientWidth;
        const hh = outer.clientHeight;
        if (w > 0 && hh > 0) {
          const bw = this.uiMinimal ? 572 : 700;
          const bh = this.uiMinimal ? 530 : 610;
          const scale = Math.min(w / bw, hh / bh, this.uiMinimal ? 1.85 : 1.38);
          board.style.setProperty('--rv-scale', scale.toFixed(4));
        }
      }
      if (selfBar && g) {
        const sw = selfBar.clientWidth;
        if (sw > 0) {
          const melds = g.melds[h] || [];
          const handLen = g.hands[h]?.length || 13;
          // Lock layout capacity to the 14-tile drawn state for the current meld count so
          // tile sizes stay completely steady between "내 차례" (14 tiles) and "AI 생각 중" (13 tiles).
          const layoutHandLen = Math.max(handLen, Math.max(2, 14 - melds.length * 3));
          const vh = window.innerHeight || 800;
          const maxTileW = vh <= 500
            ? Math.max(30, Math.min(46, Math.floor(vh * 0.115)))
            : (this.uiMinimal ? 60 : 54);
          const { hdW, mlW, compact } = computeHandTileWidths(
            sw,
            0,
            layoutHandLen,
            melds,
            0,
            true,
            maxTileW,
          );
          selfBar.style.setProperty('--hd-w', `${hdW}px`);
          selfBar.style.setProperty('--ml-w', `${mlW}px`);
          selfBar.classList.toggle('is-compact-hand', compact);
        }
      }
    };
    update();
    window.requestAnimationFrame(update);
    this.resizeObs = new ResizeObserver(update);
    if (outer) this.resizeObs.observe(outer);
    if (selfBar) this.resizeObs.observe(selfBar);
    this.resizeHandler = () => {
      update();
      window.setTimeout(update, 120);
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
    for (let i = 0; i < 3; i++) {
      if (this.randomBotKeys[i] !== 'random' && !valid.has(this.randomBotKeys[i])) {
        this.randomBotKeys[i] = 'random';
      }
    }
    for (const rel of ['shimocha', 'toimen', 'kamicha'] as const) {
      if (this.customSeatKeys[rel] !== 'random' && !valid.has(this.customSeatKeys[rel])) {
        this.customSeatKeys[rel] = 'random';
      }
    }
    if (this.coachModelKey !== 'auto' && !valid.has(this.coachModelKey)) {
      this.coachModelKey = 'auto';
    }
  }

  private resolveCoachOption(opts: LiveAiOption[]): LiveAiOption | null {
    if (!opts.length) return null;
    if (this.coachModelKey !== 'auto') {
      const found = opts.find((o) => o.key === this.coachModelKey);
      if (found) return found;
    }
    return (
      opts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ||
      opts.find((o) => o.model.engine === 'miai') ||
      opts.find((o) => o.model.engine === 'prism') ||
      opts[0]
    );
  }

  private pickDistinctRandom(opts: LiveAiOption[], usedKeys: Set<string>): LiveAiOption {
    const unused = opts.filter((o) => !usedKeys.has(o.key));
    const src = unused.length > 0 ? unused : opts;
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
    this.lastCoachFeedback = null;
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;

    const pnum = this.mode === '3p' ? 3 : 4;
    this.humanSeat = this.humanSeatChoice === 'east' ? 0 : Math.floor(Math.random() * pnum);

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
    this.render();

    try {
      await this.aiPool.initForMatch({
        mode: this.mode,
        eastOnly: this.matchLength === 'east',
        seatOptions: seatAiMap,
        coachSeat: coachOpt ? this.humanSeat : undefined,
        coachOption: coachOpt,
        onStatus: (msg) => {
          if (token !== this.matchToken) return;
          this.loadingStatus = msg;
          this.render();
        },
      });
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = new RiichiLiveGame({
        mode: this.mode,
        matchLength: this.matchLength,
        allowWestExtension: this.allowWestExtension,
        seatConfigs,
      });
      this.render();
      void this.driveGameLoop(token);
    } catch (err) {
      if (token !== this.matchToken) return;
      this.loadingStatus = '';
      this.game = null;
      this.cb.showToast(err instanceof Error ? err.message : String(err));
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
    if (!this.coachOptActive) {
      const ok = await this.ensureLiveCoach(token);
      if (!ok || token !== this.matchToken) return;
    }
    const g = this.game;
    const evalRes = await this.aiPool.evaluateHumanTurn(
      `${g.roundNo}:${g.honba}`,
      g.roundEvents,
      this.showDangerBar,
    );
    if (token !== this.matchToken) return;
    this.currentCoachEval = evalRes;
    this.render();
  }

  private async driveGameLoop(token: number): Promise<void> {
    while (token === this.matchToken && this.game) {
      const g = this.game;

      if (g.phase === 'round_end' || g.phase === 'match_end') {
        this.thinkingSeat = null;
        this.currentCoachEval = null;
        await this.aiPool.finishRound(`${g.roundNo}:${g.honba}`, g.roundEvents);
        this.render();
        return;
      }

      if (g.phase === 'own_turn') {
        const actor = g.currentActor;
        const legal = g.getLegalActions(actor);
        if (!legal.length) return;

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
          if (g.riichi[actor] && legal.length === 1) {
            this.render();
            const delay = this.aiPace === 'instant' ? 20 : this.aiPace === 'fast' ? 120 : 280;
            await this.sleep(delay);
            if (token !== this.matchToken) return;
            g.applyOwnAction(actor, legal[0]);
            this.render();
            continue;
          }
          // Auto-tsumogiri if user enabled '자동 버림' (never skips tsumo!)
          if (this.autoDiscard && !legal.some((a) => a.kind === 'tsumo')) {
            const drawnT = g.afterCall ? null : g.drawnTile[actor];
            const autoAct =
              (drawnT ? legal.find((a) => a.kind === 'discard' && a.tile === drawnT) : undefined) ??
              legal.find((a) => a.kind === 'discard');
            if (autoAct) {
              this.render();
              const delay = this.aiPace === 'instant' ? 20 : this.aiPace === 'fast' ? 90 : 220;
              await this.sleep(delay);
              if (token !== this.matchToken) return;
              g.applyOwnAction(actor, { ...autoAct, tsumogiri: Boolean(drawnT && autoAct.tile === drawnT) });
              this.render();
              continue;
            }
          }
          this.currentCoachEval = null;
          this.render();
          if (legal.length > 1) {
            void this.refreshHumanCoach(token);
          }
          return;
        }

        // AI turn
        this.thinkingSeat = actor;
        this.render();
        const t0 = performance.now();
        const { chosen } = await this.aiPool.chooseAction(
          actor,
          `${g.roundNo}:${g.honba}`,
          g.roundEvents,
          legal,
        );
        if (token !== this.matchToken) return;
        const minWait = this.aiPace === 'instant' ? 0 : this.aiPace === 'fast' ? 70 : 300;
        const elapsed = performance.now() - t0;
        if (elapsed < minWait) await this.sleep(minWait - elapsed);
        if (token !== this.matchToken) return;
        g.applyOwnAction(actor, chosen);
        this.thinkingSeat = null;
        this.render();
        continue;
      }

      if (g.phase === 'reaction') {
        const pendingAi = g.pendingReactionSeats.filter(
          (s) => s !== this.humanSeat && !g.reactionChoices.has(s),
        );
        for (const s of pendingAi) {
          const legal = g.getLegalActions(s);
          if (!legal.length) continue;
          this.thinkingSeat = s;
          this.render();
          const { chosen } = await this.aiPool.chooseAction(
            s,
            `${g.roundNo}:${g.honba}`,
            g.roundEvents,
            legal,
          );
          if (token !== this.matchToken) return;
          g.submitReaction(s, chosen);
        }
        this.thinkingSeat = null;

        if (g.phase !== 'reaction') {
          this.render();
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
              this.render();
              continue;
            }
          }
          this.currentCoachEval = null;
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

  private recordCoachFeedbackForAction(action: LiveLegalAction): void {
    if (!this.game || this.liveCoachMode === 'off') return;
    const cands = this.currentCoachEval?.candidates;
    if (!cands || cands.length < 2) return;
    const best = cands[0];
    const actStr = action.actionStr;
    const matchCand =
      cands.find((c) => c.action === actStr) ||
      (action.kind === 'riichi'
        ? cands.find((c) => c.action === 'riichi' || c.action.startsWith('riichi:'))
        : undefined) ||
      (action.tile
        ? cands.find((c) => tileKind(c.action) === tileKind(action.tile!) && !c.action.includes(':'))
        : undefined);
    const actualProb = matchCand ? matchCand.prob : 0;
    const isMatch =
      best.action === actStr ||
      (action.kind === 'riichi' && (best.action === 'riichi' || best.action.startsWith('riichi:'))) ||
      (Boolean(action.tile) &&
        !best.action.includes(':') &&
        tileKind(best.action) === tileKind(action.tile!) &&
        isRedTile(best.action) === isRedTile(action.tile!));
    const thresh = this.blunderThresholdPct / 100;
    const verdict: 'match' | 'inacc' | 'blunder' = isMatch
      ? 'match'
      : actualProb < thresh
        ? 'blunder'
        : 'inacc';

    this.coachJudged++;
    if (verdict === 'match') this.coachMatches++;
    if (verdict === 'blunder') this.coachBlunders++;
    const turnNum = (this.game.rivers[this.humanSeat]?.length || 0) + 1;
    this.lastCoachFeedback = {
      turnLabel: `${BAKAZE_KO[this.game.bakaze] || this.game.bakaze}${this.game.kyokuNum}국 ${turnNum}순`,
      actual: actStr,
      actualProb,
      best: best.action,
      bestProb: best.prob,
      verdict,
      topCandidates: cands.slice(0, 6),
      tenpai: this.currentCoachEval?.tenpai,
      valueProbs: this.currentCoachEval?.valueProbs,
      calledTile: this.game.reactionTrigger?.tile,
      calledFrom: this.game.reactionTrigger?.actor,
    };
  }

  private async handleHumanAction(action: LiveLegalAction): Promise<void> {
    if (!this.game) return;
    const token = this.matchToken;
    this.recordCoachFeedbackForAction(action);
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;

    if (this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
      this.game.applyOwnAction(this.humanSeat, action);
    } else if (this.game.phase === 'reaction') {
      this.game.submitReaction(this.humanSeat, action);
    }
    this.render();
    await this.driveGameLoop(token);
  }

  private openCurrentMatchForReview(): void {
    if (!this.game) return;
    if (this.game.completedRoundsEvents.length === 0) {
      this.cb.showToast('완료된 국이 1국 이상 있어야 복기할 수 있습니다.');
      return;
    }
    const paipu = this.game.toParsedPaipu();
    const seat = this.humanSeat;
    this.destroyMatch();
    this.cb.onOpenPaipuForReview(paipu, seat);
  }

  private downloadCurrentMjai(): void {
    if (!this.game || this.game.completedRoundsEvents.length === 0) {
      this.cb.showToast('저장할 완료된 국 기록이 아직 없습니다.');
      return;
    }
    const jsonl = this.game.exportMjaiJsonl();
    const blob = new Blob([jsonl], { type: 'application/x-ndjson;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `paipu-live-${this.game.mode}-${Date.now()}.jsonl`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  render(): void {
    if (!this.container) return;
    if (this.loadingStatus) {
      this.disconnectBoardScaler();
      this.container.innerHTML = `
        <section class="pr-card pr-play-loading">
          <div class="pr-spinner" aria-hidden="true"></div>
          <h3>AI 대국 테이블 준비 중</h3>
          <p class="pr-muted">${esc(this.loadingStatus)}</p>
        </section>
      `;
      translateDomTree(this.container, getSavedLang());
      return;
    }
    if (!this.game) {
      this.disconnectBoardScaler();
      this.renderLobby();
    } else {
      this.renderTable();
    }
    translateDomTree(this.container, getSavedLang());
  }

  private renderLobby(): void {
    if (!this.container) return;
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
    const engineCls = (o: LiveAiOption) =>
      o.model.engine === 'prism' ? 'is-prism' : o.model.engine === 'pxr' ? 'is-pxr' : 'is-miai';

    const miaiOpts = opts.filter((o) => o.model.engine === 'miai');
    const quickFillHtml =
      opts.length > 0
        ? `
          <div class="pr-play-quickfill">
            <span class="pr-play-qf-lbl">전원 채우기</span>
            <div class="pr-play-mchip-wrap">
              <div class="pr-play-mchip-row">
                <button type="button" class="pr-play-mchip${allMatchKey('random') ? ' is-active' : ''}" data-play-fill-all="random">전부 랜덤</button>
                <button type="button" class="pr-play-mchip" id="pr-play-bots-shuffle">랜덤 조합</button>
                ${
                  miaiOpts.length >= 2
                    ? `<button type="button" class="pr-play-mchip is-miai" id="pr-play-fill-miai-mix">Miai 혼합</button>`
                    : ''
                }
                ${opts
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

    const botToggleRowHtml = (idx: 0 | 1 | 2, title: string) => {
      const cur = this.randomBotKeys[idx] || 'random';
      return `
        <div class="pr-play-slot-row">
          <span class="pr-play-slot-lbl">${esc(title)}</span>
          <div class="pr-play-mchip-wrap">
            <div class="pr-play-mchip-row">
              <button type="button" class="pr-play-mchip${cur === 'random' ? ' is-active' : ''}" data-play-bot-pick="${idx}" data-play-key="random">랜덤</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${cur === o.key ? ' is-active' : ''}" data-play-bot-pick="${idx}" data-play-key="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}</button>`,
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
            <div class="pr-play-mchip-row">
              <button type="button" class="pr-play-mchip${cur === 'random' ? ' is-active' : ''}" data-play-seat-pick="${rel}" data-play-key="random">랜덤</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${cur === o.key ? ' is-active' : ''}" data-play-seat-pick="${rel}" data-play-key="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}</button>`,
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
            <div class="pr-play-mchip-row">
              <button type="button" class="pr-play-mchip${this.coachModelKey === 'auto' ? ' is-active' : ''}" data-play-coach-pick="auto">자동</button>
              ${opts
                .map(
                  (o) =>
                    `<button type="button" class="pr-play-mchip ${engineCls(o)}${this.coachModelKey === o.key ? ' is-active' : ''}" data-play-coach-pick="${esc(o.key)}" title="${esc(o.label)}">${esc(o.shortLabel)}</button>`,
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

    this.container.innerHTML = `
      <section class="pr-card pr-play-lobby">
        <div class="pr-card-head">
          <h2>AI 실시간 대국</h2>
        </div>
        <p class="pr-muted" style="font-size:0.82rem;margin:-4px 0 12px">내 기기에 저장된 AI로 서버 연결 없이 바로 대국할 수 있어요.</p>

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
              <button type="button" class="seg-btn${this.matchLength === 'single' ? ' active' : ''}" data-play-len="single">1국 연습</button>
              <button type="button" class="seg-btn${this.matchLength === 'east' ? ' active' : ''}" data-play-len="east">동풍전</button>
              <button type="button" class="seg-btn${this.matchLength === 'south' ? ' active' : ''}" data-play-len="south">반장전</button>
            </div>
            ${
              this.matchLength !== 'single'
                ? `<label class="pr-check-inline" style="margin-top:2px">
                    <input type="checkbox" id="pr-play-west-ext"${this.allowWestExtension ? ' checked' : ''} />
                    <span>서입 허용 (${this.mode === '3p' ? '4만점' : '3만점'} 미만)</span>
                  </label>`
                : ''
            }
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">내 시작 자리</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.humanSeatChoice === 'random' ? ' active' : ''}" data-play-hseat="random">랜덤</button>
              <button type="button" class="seg-btn${this.humanSeatChoice === 'east' ? ' active' : ''}" data-play-hseat="east">동가 (오야)</button>
            </div>
          </div>

          <div class="pr-play-group">
            <span class="pr-play-lbl">AI 속도</span>
            <div class="seg">
              <button type="button" class="seg-btn${this.aiPace === 'instant' ? ' active' : ''}" data-play-pace="instant">즉시</button>
              <button type="button" class="seg-btn${this.aiPace === 'fast' ? ' active' : ''}" data-play-pace="fast">빠름</button>
              <button type="button" class="seg-btn${this.aiPace === 'normal' ? ' active' : ''}" data-play-pace="normal">보통</button>
            </div>
          </div>
        </div>

        <div class="pr-play-opp-box">
          <div class="pr-play-opp-head">
            <div class="seg">
              <button type="button" class="seg-btn${this.assignMode === 'random' ? ' active' : ''}" data-play-assign="random">랜덤 자리 배치</button>
              <button type="button" class="seg-btn${this.assignMode === 'custom' ? ' active' : ''}" data-play-assign="custom">상가 · 대면 · 하가 지정</button>
            </div>
            <label class="pr-check-inline">
              <input type="checkbox" id="pr-play-hide-opp"${this.hideOpponentNames ? ' checked' : ''} />
              <span>상대 AI 이름 숨기기</span>
            </label>
          </div>

          ${
            opts.length === 0
              ? noModelsHtml
              : `
                ${quickFillHtml}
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
                <button type="button" class="seg-btn${this.discardControl === 'auto' ? ' active' : ''}" data-play-discard-ctrl="auto">자동</button>
                <button type="button" class="seg-btn${this.discardControl === 'double' ? ' active' : ''}" data-play-discard-ctrl="double">항상 2탭</button>
                <button type="button" class="seg-btn${this.discardControl === 'single' ? ' active' : ''}" data-play-discard-ctrl="single">항상 1탭</button>
              </div>
            </div>
          </div>

          <div class="pr-play-assist-list">
            <label class="pr-play-assist-row">
              <div>
                <strong>작혼 어시스트</strong>
                <span class="pr-muted">도라 강조 · 바닥 동일패 표시 · 대기패 남은 매수</span>
              </div>
              <input type="checkbox" id="pr-play-assist-hl"${this.assistHighlight ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>리치 현물 표시</strong>
                <span class="pr-muted">리치한 상대 전원에게 안전한 현물 패에 초록색 밑줄 표시</span>
              </div>
              <input type="checkbox" id="pr-play-genbutsu"${this.showGenbutsu ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>상대 방총 위험도 바</strong>
                <span class="pr-muted">손패 하단 하가(청) · 대면(황) · 상가(적) 위험도 표시</span>
              </div>
              <input type="checkbox" id="pr-play-danger-bar"${this.showDangerBar ? ' checked' : ''} />
            </label>
          </div>
        </div>

        <div class="pr-play-start-row">
          <span class="pr-muted" style="font-size:0.84rem">대국 종료 후 패보를 바로 AI 복기 화면으로 넘길 수 있습니다.</span>
        </div>

        <div class="pr-play-start-fab">
          <button type="button" class="pr-btn pr-btn-primary pr-play-start-fab-btn" id="pr-play-start-btn" ${opts.length === 0 ? 'disabled' : ''}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>
            <span>대국 시작</span>
          </button>
        </div>
      </section>
    `;

    this.container.querySelectorAll<HTMLButtonElement>('[data-play-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.mode = b.dataset.playMode as GameMode;
        this.syncPoolDefaults();
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-len]').forEach((b) =>
      b.addEventListener('click', () => {
        this.matchLength = b.dataset.playLen as MatchLength;
        this.render();
      }),
    );
    document.getElementById('pr-play-west-ext')?.addEventListener('change', (e) => {
      this.allowWestExtension = (e.target as HTMLInputElement).checked;
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hseat]').forEach((b) =>
      b.addEventListener('click', () => {
        this.humanSeatChoice = b.dataset.playHseat as 'random' | 'east';
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-pace]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiPace = b.dataset.playPace as AiPaceMode;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-assign]').forEach((b) =>
      b.addEventListener('click', () => {
        this.assignMode = b.dataset.playAssign as 'random' | 'custom';
        this.render();
      }),
    );
    document.getElementById('pr-play-hide-opp')?.addEventListener('change', (e) => {
      this.hideOpponentNames = (e.target as HTMLInputElement).checked;
    });

    const fillAllSlots = (keys: [string, string, string]) => {
      if (this.assignMode === 'random') {
        this.randomBotKeys = [keys[0], keys[1], keys[2]];
      } else {
        this.customSeatKeys = { kamicha: keys[0], toimen: keys[1], shimocha: keys[2] };
      }
      this.render();
    };
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-fill-all]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.playFillAll || 'random';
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
      const picks: [string, string, string] = [
        miaiOpts[0 % miaiOpts.length].key,
        miaiOpts[1 % miaiOpts.length].key,
        miaiOpts[2 % miaiOpts.length].key,
      ];
      fillAllSlots(picks);
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-bot-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.playBotPick);
        const key = b.dataset.playKey || 'random';
        if (idx >= 0 && idx < 3) {
          this.randomBotKeys[idx] = key;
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
          this.render();
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-coach-pick]').forEach((b) =>
      b.addEventListener('click', () => {
        this.coachModelKey = b.dataset.playCoachPick || 'auto';
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-coach-mode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.liveCoachMode = b.dataset.playCoachMode as LiveCoachMode;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-blunder-pct]').forEach((b) =>
      b.addEventListener('click', () => {
        this.blunderThresholdPct = Number(b.dataset.playBlunderPct) as 1 | 3 | 5 | 10;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-discard-ctrl]').forEach((b) =>
      b.addEventListener('click', () => {
        this.discardControl = b.dataset.playDiscardCtrl as DiscardControlMode;
        this.render();
      }),
    );
    document.getElementById('pr-play-assist-hl')?.addEventListener('change', (e) => {
      this.assistHighlight = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('pr-play-genbutsu')?.addEventListener('change', (e) => {
      this.showGenbutsu = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('pr-play-danger-bar')?.addEventListener('change', (e) => {
      this.showDangerBar = (e.target as HTMLInputElement).checked;
    });
    document.getElementById('pr-play-goto-models')?.addEventListener('click', () => {
      this.cb.onGoToModels();
    });
    document.getElementById('pr-play-start-btn')?.addEventListener('click', () => {
      void this.startMatch();
    });

    // Subtle edge-fade cues on horizontally scrollable mobile chip strips
    this.container.querySelectorAll<HTMLElement>('.pr-play-mchip-wrap').forEach((wrap) => {
      const row = wrap.querySelector<HTMLElement>('.pr-play-mchip-row');
      if (!row) return;
      const sync = () => {
        const maxScroll = row.scrollWidth - row.clientWidth;
        const canScroll = maxScroll > 3;
        wrap.classList.toggle('is-fade-left', canScroll && row.scrollLeft > 4);
        wrap.classList.toggle('is-fade-right', canScroll && row.scrollLeft < maxScroll - 4);
      };
      row.addEventListener('scroll', sync, { passive: true });
      window.requestAnimationFrame(sync);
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
    const river = g.rivers[seat];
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
            const k = tileKind(r.tile);
            const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(r.tile));
            const isSame = this.assistHighlight && hiKind >= 0 && k === hiKind;
            const cls = [
              r.riichi ? 'is-riichi' : '',
              r.tsumogiri ? 'is-tsumogiri' : '',
              r.called ? 'is-called' : '',
              isLast ? 'is-last' : '',
              isLast && callGlowKind ? 'is-call-target-glow' : '',
              isLast && callGlowKind === 'ron' ? 'is-call-ron' : '',
              isDora ? 'is-dora-glow' : '',
              isSame ? 'is-play-same-hi' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return renderViewerTile(r.tile, 'rv', cls, ` data-tile-kind="${k}"`);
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

    const latestDiscardActor = g.reactionTrigger?.kind === 'dahai' ? g.reactionTrigger.actor : -1;
    const seatLabel = (s: number) => {
      const cfg = g.seatConfigs[s];
      if (cfg.isHuman) return cfg.name;
      return this.hideOpponentNames ? `AI ${s + 1}` : cfg.modelLabel || cfg.name;
    };
    const seatShortAiAbbr = (s: number) => {
      if (this.hideOpponentNames) return `A${s + 1}`;
      const raw = String(g.seatConfigs[s]?.modelLabel || g.seatConfigs[s]?.name || '').trim();
      const low = raw.toLowerCase();
      if (low.includes('prism')) return 'Pr';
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
    const genbutsuKinds = this.showGenbutsu ? g.getRiichiGenbutsuKinds(h) : new Set<number>();
    const hand = g.hands[h];
    const activeTileHint =
      this.hoveredTile ?? (this.selectedHandIdx !== null ? hand[this.selectedHandIdx] ?? null : null);
    const hiKind = this.assistHighlight && activeTileHint ? tileKind(activeTileHint) : -1;

    const humanLegal = g.getLegalActions(h);
    const isHumanOwnTurn = g.phase === 'own_turn' && g.currentActor === h;
    const isHumanReact = g.phase === 'reaction' && humanLegal.length > 0;
    const waitMap = isHumanOwnTurn ? g.getDiscardWaitMap(h) : new Map<string, number[]>();
    const riichiTiles = new Set(humanLegal.filter((a) => a.kind === 'riichi').map((a) => a.tile!));
    const discardTiles = new Set(humanLegal.filter((a) => a.kind === 'discard').map((a) => a.tile!));

    const drawn = g.afterCall ? null : g.drawnTile[h];
    let drawnIdx = -1;
    if (drawn !== null && isHumanOwnTurn) {
      drawnIdx = hand.lastIndexOf(drawn);
    }

    // Build pinwheel seat groups (exact .rv-board layout from review viewer!)
    const callGlowKind: '' | 'call' | 'ron' = isHumanReact
      ? (humanLegal.some((a) => a.kind === 'ron') ? 'ron' : 'call')
      : '';
    const seatGroupsHtml = seatSlots
      .map(({ s, deg, isSelf }) => {
        const riverHtml = this.renderRiverViewerHtml(
          s,
          latestDiscardActor === s,
          doraKinds,
          hiKind,
          latestDiscardActor === s ? callGlowKind : '',
        );
        const kitaCnt = g.kitaCount[s] || 0;
        const seatKitaHtml =
          kitaCnt > 0
            ? `<span class="rv-kita-meld is-seat-pocket${isSelf ? ' is-self-pocket' : ''}" title="北×${kitaCnt}">${renderViewerTile('N', 'opp')}<span class="rv-kita-mul">×<b>${kitaCnt}</b></span></span>`
            : '';
        let oppLineHtml = '';
        if (!isSelf) {
          const oppTiles = g.hands[s] || [];
          const concHtml = oppTiles
            .map((_, ti) =>
              renderViewerTile(
                'back',
                'opp',
                g.currentActor === s && ti === oppTiles.length - 1 ? 'is-opp-drawn' : '',
              ),
            )
            .join('');
          const mList = g.melds[s] || [];
          const meldsHtml = this.renderMeldsViewerHtml(mList, s, pnum, 'opp', doraKinds, hiKind);
          const hasOppDrawn = g.currentActor === s && oppTiles.length > 0;
          const concW = oppTiles.length > 0
            ? oppTiles.length * 30 + Math.max(0, oppTiles.length - 1) + (hasOppDrawn ? 8 : 0)
            : 0;
          const meldsW = mList.length > 0
            ? mList.reduce((acc, m) => {
                if (m.type === 'ankan') return acc + 123;
                const upCnt = m.consumed?.length ? m.consumed.length : Math.max(0, (m.tiles?.length || 3) - 1);
                const hasSide = Boolean(m.called);
                const items = upCnt + (hasSide ? 1 : 0);
                const sideW = m.type === 'kakan' ? 27 : 40;
                return acc + upCnt * 30 + (hasSide ? sideW : 0) + Math.max(0, items - 1);
              }, 0) + (mList.length - 1) * 9
            : 0;
          const secCnt = (concW > 0 ? 1 : 0) + (meldsW > 0 ? 1 : 0);
          const estRowW = concW + meldsW + Math.max(0, secCnt - 1) * 10;
          const LEFT_LIMIT = -230;
          const MAX_CORRIDOR_W = this.uiMinimal && deg === 90 ? 468 : 510;
          const oppScale = estRowW > MAX_CORRIDOR_W ? Math.max(0.7, MAX_CORRIDOR_W / estRowW) : 1;
          const rowLeft = oppScale < 1 ? LEFT_LIMIT : Math.round(Math.max(LEFT_LIMIT, -estRowW / 2));
          const rowStyle = `left:${rowLeft}px;${oppScale < 1 ? `transform:scale(${oppScale.toFixed(4)});` : ''}`;
          oppLineHtml = `
            <div class="rv-opp-hand-row" style="${rowStyle}">
              <div class="rv-opp-conc">${concHtml}</div>
              ${meldsHtml ? `<div class="rv-opp-melds">${meldsHtml}</div>` : ''}
            </div>
          `;
        }
        return `
          <div class="rv-seat-group" style="transform: rotate(${deg}deg);">
            ${riverHtml}
            ${seatKitaHtml}
            ${oppLineHtml}
          </div>
        `;
      })
      .join('');

    const livePlayerName = this.cb.getPlayerName() || g.seatConfigs[h]?.name || '나';
    if (g.seatConfigs[h]?.isHuman) {
      g.seatConfigs[h].name = livePlayerName;
    }

    // Upright, always-readable seat nameplates positioned cleanly on the 700x610 board
    const seatPlatesHtml = seatSlots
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

    // Compass edges around center box (exact .rv-edge markup from review viewer!)
    const compassEdgesHtml = seatSlots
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
        return `
          <div class="rv-edge" style="transform: rotate(${deg}deg);">
            ${isActiveTurn ? '<div class="rv-edge-turn"></div>' : ''}
            ${g.riichi[s] ? '<div class="rv-edge-riichi" title="리치"></div>' : ''}
            <div class="rv-edge-bar">
              <span class="rv-wind${isDealer ? ' dealer' : ''}">${wTxt}</span>
              ${scoreHtml}
            </div>
          </div>
        `;
      })
      .join('');

    // 5-slot Dora indicator row (도라표시패)
    const doraSlots: string[] = [];
    for (let i = 0; i < 5; i++) {
      const code = i < g.doraIndicators.length ? g.doraIndicators[i] : 'back';
      doraSlots.push(
        renderViewerTile(
          code,
          'dora',
          '',
          '',
          code === 'back' ? undefined : doraIndicatorTitle(code, g.mode),
        ),
      );
    }

    // Live Coach probability map per tile (for "항상 표시" mode)
    const liveProbByTile = new Map<string, number>();
    let liveBestTile = '';
    if (this.liveCoachMode === 'always' && this.currentCoachEval?.candidates?.length) {
      for (const c of this.currentCoachEval.candidates) {
        const tc = actionTileCode(c.action);
        if (!tc) continue;
        if (!liveBestTile) liveBestTile = tc;
        const prev = liveProbByTile.get(tc) ?? 0;
        if (c.prob > prev) liveProbByTile.set(tc, c.prob);
      }
    }
    const dangerMap = this.showDangerBar ? this.currentCoachEval?.oppDanger : undefined;

    // Self hand tiles inside `.rv-self-bar` (exact review viewer look!)
    const handHtml = hand
      .map((t, idx) => {
        const isDrawn = idx === drawnIdx;
        const canClick = this.riichiSelectMode
          ? riichiTiles.has(t)
          : isHumanOwnTurn && discardTiles.has(t);
        const k = tileKind(t);
        const isTenpai = isHumanOwnTurn && waitMap.has(t);
        const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(t));
        const isGenbutsu = this.showGenbutsu && genbutsuKinds.has(k);
        const isSelected = this.selectedHandIdx === idx;

        // Live probability bar above tile when liveCoachMode === 'always'
        const prob = liveProbByTile.get(t) ?? liveProbByTile.get(t.replace('r', '')) ?? 0;
        const probPct = Math.round(prob * 100);
        const barH = Math.round(Math.min(1, prob) * 34);
        const isBest = Boolean(liveBestTile && liveBestTile === t);
        const barHtml =
          this.liveCoachMode === 'always'
            ? isHumanOwnTurn
              ? `<span class="pr-play-prob-bar${isBest ? ' is-best' : ''}">${probPct >= 2 ? `<span class="pr-play-prob-lbl">${probPct}%</span>` : ''}<span class="pr-play-prob-fill" style="height:${barH}px"></span></span>`
              : `<span class="pr-play-prob-bar is-idle" aria-hidden="true"></span>`
            : '';

        // 3-opponent danger bar under tile (shimo blue, toimen yellow, kami red)
        const dArr = dangerMap?.[t] ?? dangerMap?.[t.replace('r', '')];
        let dangerHtml = '';
        if (this.showDangerBar && dArr && dArr.length > 0) {
          const segs =
            dArr.length >= 3
              ? [
                  { cls: 'is-shimo', v: dArr[0] },
                  { cls: 'is-toimen', v: dArr[1] },
                  { cls: 'is-kami', v: dArr[2] },
                ]
              : dArr.length === 2
                ? [
                    { cls: 'is-shimo', v: dArr[0] },
                    { cls: 'is-kami', v: dArr[1] },
                  ]
                : [{ cls: 'is-kami', v: dArr[0] }];
          dangerHtml = `<span class="pr-play-danger-bars" title="${segs.map((x) => `${Math.round(x.v * 100)}%`).join(' / ')}">${segs
            .map(
              (x) =>
                `<span class="pr-play-dtrack"><span class="pr-play-dfill ${x.cls}" style="width:${Math.min(100, Math.round(x.v * 250))}%"></span></span>`,
            )
            .join('')}</span>`;
        }

        const tileCls = [
          canClick ? 'is-clickable' : '',
          isDora ? 'is-dora-glow' : '',
        ]
          .filter(Boolean)
          .join(' ');

        return `
          <button
            type="button"
            class="pr-play-hand-btn${isDrawn ? ' is-drawn' : ''}${canClick ? ' is-clickable' : ' is-dim'}${this.riichiSelectMode && canClick ? ' is-riichi-cand' : ''}${isTenpai ? ' is-tenpai-cand' : ''}${isGenbutsu ? ' is-genbutsu' : ''}${isSelected ? ' is-selected' : ''}${isBest && this.liveCoachMode === 'always' && isHumanOwnTurn ? ' is-ai-best' : ''}"
            data-play-hand-idx="${idx}"
            data-play-hand-tile="${esc(t)}"
            ${canClick ? '' : 'disabled'}
          >
            ${barHtml}
            ${renderViewerTile(t, 'hd', tileCls)}
            ${dangerHtml}
          </button>
        `;
      })
      .join('');

    const selfMeldsHtml = this.renderMeldsViewerHtml(g.melds[h], h, pnum, 'ml', doraKinds, hiKind);
    const selfKitaHtml = '';

    // Action buttons above hand (with thin top horizontal AI % bar when liveCoachMode === 'always')
    const showActAiBar = this.liveCoachMode === 'always' && Boolean(this.currentCoachEval?.candidates?.length);
    const actCands = showActAiBar ? this.currentCoachEval?.candidates : undefined;
    const renderActBtn = (opts: {
      cls: string;
      labelHtml: string;
      id?: string;
      exact?: string;
      pick?: 'chi' | 'pon' | 'ankan' | 'kakan';
      probGroup?: 'chi' | 'pon' | 'riichi' | 'ankan' | 'kakan' | 'daiminkan' | 'kita' | 'tsumo' | 'ron' | 'pass';
    }) => {
      const info =
        actCands && (opts.exact || opts.probGroup)
          ? computeActionButtonProb(actCands, { exact: opts.exact, group: opts.probGroup })
          : null;
      const pct = info ? Math.round(info.prob * 100) : 0;
      const pctTxt = info ? (info.prob > 0 && info.prob < 0.01 ? '<1%' : `${pct}%`) : '';
      const aiBarHtml = info
        ? `<span class="pr-play-act-ai${info.isBest ? ' is-best' : ''}"><span class="pr-play-act-ai-pct">${pctTxt}</span><span class="pr-play-act-ai-track"><span class="pr-play-act-ai-fill" style="width:${pct}%"></span></span></span>`
        : '';
      const attrs = [
        opts.id ? `id="${esc(opts.id)}"` : '',
        opts.exact ? `data-play-exact="${esc(opts.exact)}"` : '',
        opts.pick ? `data-play-pick="${esc(opts.pick)}"` : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<button type="button" class="pr-play-act-btn ${opts.cls}${info ? ' has-ai' : ''}${info?.isBest ? ' is-ai-best' : ''}" ${attrs}>${aiBarHtml}<span class="pr-play-act-lbl">${opts.labelHtml}</span></button>`;
    };

    const actionBtns: string[] = [];
    if (this.riichiSelectMode) {
      actionBtns.push(
        `<span class="pr-play-prompt-txt">리치 선언할 타패를 선택하세요</span>`,
        `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub"><span class="pr-play-act-lbl">취소</span></button>`,
      );
    } else if (this.callPickerKind) {
      const variants = humanLegal.filter((a) => a.kind === this.callPickerKind);
      const pickCtx: ActionVisualContext = {
        calledTile: g.reactionTrigger?.tile,
        calledFrom: g.reactionTrigger?.actor,
        ownerSeat: h,
        players: pnum,
      };
      for (const v of variants) {
        const preview = renderActionVisualHtml(v.actionStr, pickCtx);
        actionBtns.push(
          renderActBtn({
            cls: 'is-call is-picker',
            labelHtml: preview,
            exact: v.actionStr,
          }),
        );
      }
      actionBtns.push(
        `<button type="button" class="pr-play-act-btn is-pass" id="pr-play-cancel-sub"><span class="pr-play-act-lbl">취소</span></button>`,
      );
    } else if (isHumanOwnTurn || isHumanReact) {
      const tsumo = humanLegal.find((a) => a.kind === 'tsumo');
      const ron = humanLegal.find((a) => a.kind === 'ron');
      const riichis = humanLegal.filter((a) => a.kind === 'riichi');
      const chis = humanLegal.filter((a) => a.kind === 'chi');
      const pons = humanLegal.filter((a) => a.kind === 'pon');
      const dkan = humanLegal.find((a) => a.kind === 'daiminkan');
      const ankans = humanLegal.filter((a) => a.kind === 'ankan');
      const kakans = humanLegal.filter((a) => a.kind === 'kakan');
      const kita = humanLegal.find((a) => a.kind === 'kita');
      const kyushu = humanLegal.find((a) => a.kind === 'kyushu');
      const pass = humanLegal.find((a) => a.kind === 'pass');

      if (tsumo) actionBtns.push(renderActBtn({ cls: 'is-win', labelHtml: '쯔모', exact: 'tsumo', probGroup: 'tsumo' }));
      if (ron) actionBtns.push(renderActBtn({ cls: 'is-win', labelHtml: '론', exact: 'ron', probGroup: 'ron' }));
      if (riichis.length) actionBtns.push(renderActBtn({ cls: 'is-riichi', labelHtml: '리치', id: 'pr-play-btn-riichi', probGroup: 'riichi' }));
      if (chis.length === 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '치', exact: chis[0].actionStr, probGroup: 'chi' }));
      else if (chis.length > 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: `치 (${chis.length})`, pick: 'chi', probGroup: 'chi' }));
      if (pons.length === 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '퐁', exact: pons[0].actionStr, probGroup: 'pon' }));
      else if (pons.length > 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: `퐁 (${pons.length})`, pick: 'pon', probGroup: 'pon' }));
      if (dkan) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '깡', exact: dkan.actionStr, probGroup: 'daiminkan' }));
      if (ankans.length === 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '안깡', exact: ankans[0].actionStr, probGroup: 'ankan' }));
      else if (ankans.length > 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '안깡', pick: 'ankan', probGroup: 'ankan' }));
      if (kakans.length === 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '가깡', exact: kakans[0].actionStr, probGroup: 'kakan' }));
      else if (kakans.length > 1) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '가깡', pick: 'kakan', probGroup: 'kakan' }));
      if (kita) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '북빼기', exact: 'kita', probGroup: 'kita' }));
      if (kyushu) actionBtns.push(renderActBtn({ cls: 'is-pass', labelHtml: '구종구패', exact: 'kyushu' }));
      if (pass) actionBtns.push(renderActBtn({ cls: 'is-pass', labelHtml: '패스', exact: 'skip', probGroup: 'pass' }));
    }

    const waitPreviewHtml = (() => {
      if (!activeTileHint) return '';
      const ws = waitMap.get(activeTileHint) || [];
      if (!ws.length) return '';
      const items = ws
        .map((k) => {
          const rem = this.assistHighlight ? g.getRemainingTileCount(k, h) : -1;
          return `<span class="pr-play-wait-item">${renderViewerTile(KIND_TO_STR[k], 'sm')}${rem >= 0 ? `<b>${rem}매</b>` : ''}</span>`;
        })
        .join('');
      return `<div class="pr-play-wait-pill"><span>대기패</span>${items}</div>`;
    })();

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
          const pct = hasVals ? Math.round(Math.max(0, Math.min(1, tenpaiArr![s] ?? 0)) * 100) : null;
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

    // Settlement / Match End overlay
    let overlayHtml = '';
    if ((g.phase === 'round_end' || g.phase === 'match_end') && g.lastSettlement) {
      const st = g.lastSettlement;
      const winBlocks =
        st.kind === 'hora' && st.winners?.length
          ? st.winners
              .map((w) => {
                const who = seatLabel(w.seat);
                const fromLbl = w.isTsumo ? '쯔모' : `론 (${seatLabel(w.target)} 방총)`;
                const handTiles = w.hand13.map((t) => renderViewerTile(t, 'sm')).join('');
                const winTileHtml = renderViewerTile(w.winTile, 'sm');
                const meldsHtml = this.renderMeldsViewerHtml(w.melds, w.seat, pnum, 'sm', doraKinds, -1);
                const yakuHtml = w.eval.yaku
                  .map((y) => `<span class="pr-play-yaku-chip">${esc(y.name)} <b>${y.han}</b></span>`)
                  .join('');
                return `
                  <div class="pr-play-win-card">
                    <div class="pr-play-win-head">
                      <strong>${esc(who)} · ${esc(fromLbl)}</strong>
                      <span class="pr-play-win-pts">${esc(w.eval.label)} · +${w.pointsWon.toLocaleString()}</span>
                    </div>
                    <div class="pr-play-win-hand">
                      <span class="pr-play-win-conc">${handTiles}<span class="pr-play-win-sep">+</span>${winTileHtml}</span>${meldsHtml ? `<span class="pr-play-win-melds">${meldsHtml}</span>` : ''}
                    </div>
                    <div class="pr-play-yaku-list">${yakuHtml}</div>
                  </div>
                `;
              })
              .join('')
          : `<div class="pr-play-draw-banner">${esc(st.reason || '유국')}</div>`;

      const doraSettleHtml = (() => {
        if (st.kind !== 'hora') return '';
        const hasRiichiWin = Boolean(st.winners?.some((w) => g.riichi[w.seat]));
        const openDoraTiles = g.doraIndicators
          .map((t) => renderViewerTile(t, 'sm', '', '', doraIndicatorTitle(t, g.mode, '도라표시패')))
          .join('');
        const uraTiles =
          hasRiichiWin && st.uraIndicators.length
            ? st.uraIndicators
                .map((t) => renderViewerTile(t, 'sm', '', '', doraIndicatorTitle(t, g.mode, '뒷도라표시패')))
                .join('')
            : g.doraIndicators.map(() => renderViewerTile('back', 'sm')).join('');
        return `
          <div class="pr-play-settle-dora">
            <div class="pr-play-ura-row">
              <span>도라표시패</span>
              <div class="pr-play-ura-tiles">${openDoraTiles}</div>
            </div>
            <div class="pr-play-ura-row">
              <span>뒷도라표시패</span>
              <div class="pr-play-ura-tiles">${uraTiles}</div>
            </div>
          </div>
        `;
      })();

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

      overlayHtml = `
        <div class="pr-play-overlay">
          <div class="pr-play-dialog">
            <div class="pr-play-dialog-head">
              <h3>${g.phase === 'match_end' ? '대국 종료 · 최종 결과' : `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국 결과`}</h3>
            </div>
            ${winBlocks}
            ${doraSettleHtml}
            <div class="pr-play-sc-table">${scoresHtml}</div>
            <div class="pr-play-dialog-acts">
              ${
                g.phase === 'match_end'
                  ? `
                    <button type="button" class="pr-btn pr-btn-primary" id="pr-play-review-now">이 대국 바로 복기하기</button>
                    <button type="button" class="pr-btn" id="pr-play-save-jsonl">패보 저장</button>
                    <button type="button" class="pr-btn" id="pr-play-rematch">다시 대국</button>
                    <button type="button" class="pr-btn" id="pr-play-back-lobby">로비로</button>
                  `
                  : `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-next-round">다음 국 →</button>`
              }
            </div>
          </div>
        </div>
      `;
    }

    const roundLabel = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국`;
    const aiModeCycleLabel =
      this.liveCoachMode === 'always'
        ? 'AI: 상시'
        : this.liveCoachMode === 'after'
          ? 'AI: 직후'
          : 'AI: OFF';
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

    const isMobileLike =
      isAndroidNativeApp() ||
      (typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches));
    const fsBtnLabel = this.isFullscreen
      ? '전체화면 해제'
      : isMobileLike
        ? '가로 전체화면'
        : '전체화면';
    const fsIconSvg = this.isFullscreen
      ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
      : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

    const activeToggleCnt = (this.autoWin ? 1 : 0) + (this.noCall ? 1 : 0) + (this.autoDiscard ? 1 : 0);
    const headerDoraHtml = g.doraIndicators
      .map((t) => renderViewerTile(t, 'sm', '', '', doraIndicatorTitle(t, g.mode)))
      .join('');
    const headerDoraTip = g.doraIndicators.map((t) => doraIndicatorTitle(t, g.mode)).join(' · ');

    const playMinCornerHtml = this.uiMinimal
      ? `
        <div class="miai-corner-btns is-left pr-play-min-corner">
          <button type="button" class="miai-corner-btn is-danger" data-play-quit-btn="1" title="대국 종료">종료</button>
          <button type="button" class="miai-corner-btn" data-play-review-btn="1" ${g.completedRoundsEvents.length === 0 ? 'disabled' : ''} title="완료된 국 복기">복기</button>
        </div>
        <div class="miai-corner-btns is-right pr-play-min-corner">
          ${
            hasAnyCoachModel
              ? `<button type="button" class="miai-corner-btn${this.liveCoachMode !== 'off' ? ' is-active' : ''}" data-play-cycle-ai-btn="1">${aiModeCycleLabel}</button>`
              : ''
          }
          <button type="button" class="miai-corner-btn${this.isFullscreen ? ' is-active' : ''}" data-play-fs-btn="1" title="${esc(fsBtnLabel)}">${fsIconSvg}</button>
          <button type="button" class="miai-corner-btn is-uimode" data-play-toggle-uimode="1" title="상세 UI로 전환">상세 UI</button>
        </div>
      `
      : '';

    this.container.innerHTML = `
      <div class="pr-viewer-wrap pr-play-room-wrap${this.uiMinimal ? ' is-play-minimal' : ''}">
        <div class="rv-room pr-play-rv-room${this.uiMinimal ? ' is-ui-minimal' : ''}">
          <div class="rv-table-pane">
            <div class="rv-table-head pr-play-rv-head">
              <div class="rv-head-left">
                <strong>${esc(roundLabel)}${g.honba > 0 ? ` ${g.honba}본장` : ''}</strong>
                <span class="pr-pill">${g.mode.toUpperCase()}</span>
                <span class="pr-muted pr-play-head-wall" style="font-size:0.8rem">남음 ${g.remainingWall}</span>
                <span class="pr-play-head-dora" title="${esc(headerDoraTip)}"><span class="pr-muted" style="font-size:0.75rem">도라표시패</span>${headerDoraHtml}</span>
              </div>
              <div class="rv-head-right">
                <button type="button" class="pr-play-tog" data-play-toggle-uimode="1" title="단순 UI로 전환">단순 UI</button>
                <button type="button" class="pr-play-tog pr-play-fs-btn${this.isFullscreen ? ' is-on' : ''}" id="pr-play-fullscreen" data-play-fs-btn="1" title="${esc(fsBtnLabel)}">${fsIconSvg}<span>${esc(fsBtnLabel)}</span></button>
                ${
                  hasAnyCoachModel
                    ? `<button type="button" class="pr-play-tog${this.liveCoachMode !== 'off' ? ' is-on' : ''}" id="pr-play-cycle-ai" data-play-cycle-ai-btn="1">${aiModeCycleLabel}</button>`
                    : ''
                }
                <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-review" data-play-review-btn="1" ${g.completedRoundsEvents.length === 0 ? 'disabled' : ''}>복기</button>
                <button type="button" class="pr-btn pr-btn-sm pr-btn-danger" id="pr-play-quit" data-play-quit-btn="1">종료</button>
              </div>
            </div>

            <div class="rv-table-stage pr-play-stage">
              ${playMinCornerHtml}
              <div class="rv-board-outer" id="pr-play-board-outer">
                <div class="rv-board">
                  ${seatGroupsHtml}
                  <div class="rv-center-box${this.showScoreDiff ? ' is-diff-pinned' : ''}" id="pr-play-center-box" title="클릭: 점수 차이 표시 전환">
                    <div class="rv-center-core pr-play-center-core">
                      <div class="rv-round-name">${esc(roundLabel)}</div>
                      <div class="rv-center-meta">
                        <span>남음 <b>${g.remainingWall}</b></span>
                      </div>
                      <div class="rv-tenbo-row">
                        <span class="rv-tenbo-item${g.honba > 0 ? ' is-nonzero' : ''}" title="본장 (연장봉) ${g.honba}개">
                          <span class="rv-tenbo is-honba" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
                          <b>×${g.honba}</b>
                        </span>
                        <span class="rv-tenbo-item${g.kyotaku > 0 ? ' is-nonzero is-riichi' : ''}" title="공탁 (리치봉) ${g.kyotaku}개">
                          <span class="rv-tenbo is-riichi" aria-hidden="true"><i></i></span>
                          <b>×${g.kyotaku}</b>
                        </span>
                      </div>
                      <div class="rv-dora-row pr-play-dora-row" aria-label="도라표시패">${doraSlots.join('')}</div>
                    </div>
                    ${compassEdgesHtml}
                  </div>
                  ${seatPlatesHtml}
                </div>
              </div>

              <div class="rv-self-bar pr-play-self-bar" id="pr-play-self-bar">
                <div class="pr-play-left-ctrl-wrap" id="pr-play-left-ctrl">
                  <span class="pr-play-turn-badge${isHumanOwnTurn || isHumanReact ? ' is-my-turn' : ''}" title="${esc(turnStatusTitle)}">${esc(turnStatusText)}</span>
                  <button type="button" class="pr-play-mob-ctrl-btn${activeToggleCnt > 0 ? ' is-on' : ''}" id="pr-play-mob-ctrl-toggle" aria-expanded="${this.mobCtrlOpen ? 'true' : 'false'}">
                    옵션${activeToggleCnt > 0 ? ` (${activeToggleCnt})` : ''} ▾
                  </button>
                  <div class="pr-play-left-controls${this.mobCtrlOpen ? ' is-open' : ''}">
                    <button type="button" class="pr-play-lbtn${this.autoWin ? ' is-on' : ''}" id="pr-play-tog-autowin">자동 화료</button>
                    <button type="button" class="pr-play-lbtn${this.noCall ? ' is-on' : ''}" id="pr-play-tog-nocall">후로 없음</button>
                    <button type="button" class="pr-play-lbtn${this.autoDiscard ? ' is-on' : ''}" id="pr-play-tog-autodiscard">자동 버림</button>
                  </div>
                </div>
                <div class="pr-play-action-tray">
                  ${waitPreviewHtml}
                  <div class="pr-play-action-bar">${actionBtns.join('')}</div>
                </div>
                <div class="rv-self-row pr-play-self-row">
                  <div class="rv-self-tiles pr-play-self-tiles">${handHtml}</div>
                  ${selfMeldsHtml || selfKitaHtml ? `<div class="rv-self-melds">${selfMeldsHtml}${selfKitaHtml}</div>` : ''}
                </div>
              </div>

              ${overlayHtml}
            </div>
          </div>

          <div class="rv-side-col pr-play-side-col">
            ${coachCardHtml}
            <section class="rv-controls-dock pr-play-dock">
              <div class="pr-play-dock-row">
                <span>AI 속도</span>
                <div class="seg">
                  <button type="button" class="seg-btn${this.aiPace === 'instant' ? ' active' : ''}" data-live-pace="instant">즉시</button>
                  <button type="button" class="seg-btn${this.aiPace === 'fast' ? ' active' : ''}" data-live-pace="fast">빠름</button>
                  <button type="button" class="seg-btn${this.aiPace === 'normal' ? ' active' : ''}" data-live-pace="normal">보통</button>
                </div>
              </div>
              <div class="pr-play-dock-toggles">
                <button type="button" class="pr-play-tog${this.assistHighlight ? ' is-on' : ''}" id="pr-play-tog-assist">작혼 어시스트</button>
                <button type="button" class="pr-play-tog${this.showGenbutsu ? ' is-on' : ''}" id="pr-play-tog-genbutsu">리치 현물</button>
                <button type="button" class="pr-play-tog${this.showDangerBar ? ' is-on' : ''}" id="pr-play-tog-danger" ${!hasAnyCoachModel ? 'disabled' : ''}>방총 위험도</button>
              </div>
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

    this.attachBoardScaler();

    // Right-click shortcut on tabletop: Pass (skip) during reaction, or Tsumogiri during own turn
    this.container.querySelector('.pr-play-stage')?.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      if (this.riichiSelectMode || this.callPickerKind || this.selectedHandIdx !== null) {
        this.riichiSelectMode = false;
        this.callPickerKind = null;
        this.selectedHandIdx = null;
        this.render();
        return;
      }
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

    // Bind table controls
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-toggle-uimode]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.uiMinimal = !this.uiMinimal;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-fs-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.setFullscreen(!this.isFullscreen);
      }),
    );
    document.getElementById('pr-play-center-box')?.addEventListener('click', () => {
      this.showScoreDiff = !this.showScoreDiff;
      this.render();
    });
    document.getElementById('pr-play-mob-ctrl-toggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobCtrlOpen = !this.mobCtrlOpen;
      this.render();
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
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-cycle-ai-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.liveCoachMode =
          this.liveCoachMode === 'off' ? 'after' : this.liveCoachMode === 'after' ? 'always' : 'off';
        this.render();
        if (this.liveCoachMode !== 'off') {
          void this.refreshHumanCoach(this.matchToken);
        }
      }),
    );
    document.getElementById('pr-play-tog-assist')?.addEventListener('click', () => {
      this.assistHighlight = !this.assistHighlight;
      this.render();
    });
    document.getElementById('pr-play-tog-genbutsu')?.addEventListener('click', () => {
      this.showGenbutsu = !this.showGenbutsu;
      this.render();
    });
    document.getElementById('pr-play-tog-danger')?.addEventListener('click', () => {
      this.showDangerBar = !this.showDangerBar;
      this.render();
      if (this.showDangerBar) {
        void this.refreshHumanCoach(this.matchToken);
      }
    });
    this.container.querySelectorAll<HTMLButtonElement>('[data-live-pace]').forEach((b) =>
      b.addEventListener('click', () => {
        this.aiPace = b.dataset.livePace as AiPaceMode;
        this.render();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-live-coach]').forEach((b) =>
      b.addEventListener('click', () => {
        this.liveCoachMode = b.dataset.liveCoach as LiveCoachMode;
        this.render();
        if (this.liveCoachMode !== 'off') {
          void this.refreshHumanCoach(this.matchToken);
        }
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-review-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.openCurrentMatchForReview();
      }),
    );
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-quit-btn]').forEach((b) =>
      b.addEventListener('click', () => {
        this.destroyMatch();
        this.render();
      }),
    );

    // Hand tile interactions (hover same-tile highlight + wait count preview + 1-tap / 2-tap discard)
    const updateSameHighlight = (kind: number) => {
      if (!this.assistHighlight || !this.container) return;
      this.container.querySelectorAll<HTMLElement>('[data-tile-kind]').forEach((el) => {
        el.classList.toggle('is-play-same-hi', kind >= 0 && Number(el.dataset.tileKind) === kind);
      });
    };

    const updateWaitTray = (tile: string | null) => {
      const tray = this.container?.querySelector('.pr-play-action-tray');
      if (!tray) return;
      tray.querySelector('.pr-play-wait-pill')?.remove();
      if (!tile) return;
      const ws = waitMap.get(tile) || [];
      if (!ws.length) return;
      const el = document.createElement('div');
      el.className = 'pr-play-wait-pill';
      el.innerHTML = `<span>대기패</span>${ws
        .map((k) => {
          const rem = this.assistHighlight ? g.getRemainingTileCount(k, h) : -1;
          return `<span class="pr-play-wait-item">${renderViewerTile(KIND_TO_STR[k], 'sm')}${rem >= 0 ? `<b>${rem}매</b>` : ''}</span>`;
        })
        .join('')}`;
      tray.prepend(el);
    };

    const doubleTap = this.usesDoubleTap();
    this.container.querySelectorAll<HTMLButtonElement>('[data-play-hand-tile]').forEach((btn) => {
      const tile = btn.dataset.playHandTile!;
      const idx = Number(btn.dataset.playHandIdx);
      const k = tileKind(tile);
      btn.addEventListener('mouseenter', () => {
        this.hoveredTile = tile;
        updateSameHighlight(k);
        updateWaitTray(tile);
      });
      btn.addEventListener('mouseleave', () => {
        if (this.hoveredTile === tile) {
          this.hoveredTile = null;
          const fallbackTile = this.selectedHandIdx !== null ? hand[this.selectedHandIdx] ?? null : null;
          updateSameHighlight(fallbackTile ? tileKind(fallbackTile) : -1);
          updateWaitTray(fallbackTile);
        }
      });
      btn.addEventListener('click', () => {
        if (doubleTap && this.selectedHandIdx !== idx) {
          this.selectedHandIdx = idx;
          this.render();
          return;
        }
        const isDrawnClick = idx === drawnIdx;
        if (this.riichiSelectMode) {
          const act = humanLegal.find((a) => a.kind === 'riichi' && a.tile === tile);
          if (act) void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick });
        } else {
          const act = humanLegal.find((a) => a.kind === 'discard' && a.tile === tile);
          if (act) void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick });
        }
      });
    });

    // Special action buttons
    document.getElementById('pr-play-btn-riichi')?.addEventListener('click', () => {
      this.riichiSelectMode = true;
      this.selectedHandIdx = null;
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
        this.callPickerKind = btn.dataset.playPick as 'chi' | 'pon' | 'ankan' | 'kakan';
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

    // Settlement / Match-end buttons
    document.getElementById('pr-play-next-round')?.addEventListener('click', () => {
      if (!this.game) return;
      this.game.advanceToNextRound();
      this.render();
      void this.driveGameLoop(this.matchToken);
    });
    document.getElementById('pr-play-review-now')?.addEventListener('click', () => {
      this.openCurrentMatchForReview();
    });
    document.getElementById('pr-play-save-jsonl')?.addEventListener('click', () => {
      this.downloadCurrentMjai();
    });
    document.getElementById('pr-play-rematch')?.addEventListener('click', () => {
      void this.startMatch();
    });
    document.getElementById('pr-play-back-lobby')?.addEventListener('click', () => {
      this.destroyMatch();
      this.render();
    });
  }
}
