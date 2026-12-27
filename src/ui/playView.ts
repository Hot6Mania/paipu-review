/**
 * Real-time Live AI Match (`AI 대국`) lobby + tabletop UI.
 * Reuses paipu-review's proven Review Viewer tabletop geometry (`.rv-room`,
 * `.rv-table-stage`, `.rv-board` 700x610 pinwheel rivers, `.rv-center-box`,
 * `.rv-self-bar`, `.rv-side-col`) with live trainer & assist overlays.
 */

import type { GameMode, MjaiEvent, StoredModelMeta } from '../engines/types.ts';
import {
  isAndroidNativeApp,
  saveTextDownloadFile,
  setNativePlayFullscreen,
} from '../native/androidBridge.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';
import { LiveAiPool, type HumanCoachEval, type LiveAiOption } from '../play/liveAiPool.ts';
import { playAudio } from '../play/playAudio.ts';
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

export interface ActionVisualContext {
  calledTile?: string;
  calledFrom?: number;
  ownerSeat?: number;
  players?: 3 | 4;
  showKanType?: boolean;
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
      const block = renderMeldBlockHtml(
        { type: 'kakan', tiles: [added, added, added, added], called: added, addedTile: added, from: kamicha, open: true },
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
        cls: 'is-call is-picker',
        labelHtml: `<span>치</span>${singleChiPreview}`,
        exact: chis[0].actionStr,
        probGroup: 'chi',
      }),
    );
  } else if (chis.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: `치 (${chis.length})`, pick: 'chi', probGroup: 'chi' }));
  }
  if (pons.length === 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '퐁', exact: pons[0].actionStr, probGroup: 'pon' }));
  } else if (pons.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: `퐁 (${pons.length})`, pick: 'pon', probGroup: 'pon' }));
  }
  if (kans.length === 1) {
    const k = kans[0];
    const lbl = k.kind === 'ankan' ? '안깡' : k.kind === 'kakan' ? '가깡' : '깡';
    const grp = k.kind === 'ankan' ? 'ankan' : k.kind === 'kakan' ? 'kakan' : 'daiminkan';
    actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: lbl, exact: k.actionStr, probGroup: grp }));
  } else if (kans.length > 1) {
    actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: `깡 (${kans.length})`, pick: 'kan', probGroup: 'kan' }));
  }
  if (kita) actionBtns.push(renderActBtn({ cls: 'is-call', labelHtml: '북빼기', exact: 'kita', probGroup: 'kita' }));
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

export interface LivePlayReviewOpenOptions {
  modelVersions?: string[];
  autoStart?: boolean;
  midGameReturn?: boolean;
}

export interface LivePlayControllerCallbacks {
  getModels: () => StoredModelMeta[];
  getPlayerName: () => string;
  onGoToModels: () => void;
  onOpenPaipuForReview: (paipu: ParsedPaipu, humanSeat: number, opts?: LivePlayReviewOpenOptions) => void;
  onOpenRawPaipuViewer?: (paipu: ParsedPaipu, humanSeat: number) => void;
  onReturnToViewerFromPlayOn?: () => void;
  showToast: (msg: string) => void;
}

const LIVE_MEMO_TAGS = ['#수비', '#리치판단', '#후로', '#패효율', '#점수상황', '#의문'] as const;

interface LiveUndoEntry {
  snapshot: LiveGameSnapshot;
  completedCount: number;
  coachJudged: number;
  coachMatches: number;
  coachBlunders: number;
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

type HumanSeatChoice = 'random' | 'east' | 'south' | 'west' | 'north';

const PLAY_LOBBY_PREFS_KEY = 'pr_play_lobby_prefs_v1';
const PLAY_AUTOSORT_KEY = 'pr_play_autosort_v1';

interface SavedLobbyPrefs {
  mode: GameMode;
  matchLength: MatchLength;
  allowWestExtension: boolean;
  assignMode: 'random' | 'custom';
  randomBotKeys: [string, string, string];
  customSeatKeys: Record<'shimocha' | 'toimen' | 'kamicha', string>;
  humanSeatChoice: HumanSeatChoice;
  hideOpponentNames: boolean;
  coachModelKey: string;
  liveCoachMode: LiveCoachMode;
  blunderThresholdPct: 1 | 3 | 5 | 10;
  aiPace: AiPaceMode;
  discardControl: DiscardControlMode;
  assistHighlight: boolean;
  showGenbutsu: boolean;
  showDangerBar: boolean;
  showTsumogiri: boolean;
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
  coachModelKey: 'auto',
  liveCoachMode: 'always',
  blunderThresholdPct: 1,
  aiPace: 'normal',
  discardControl: 'auto',
  assistHighlight: true,
  showGenbutsu: false,
  showDangerBar: false,
  showTsumogiri: true,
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

  // Trainer & Assist settings (inspired by miai-trainer, unified across Prism/Miai/PxR)
  private coachModelKey = DEFAULT_LOBBY_PREFS.coachModelKey;
  private liveCoachMode: LiveCoachMode = DEFAULT_LOBBY_PREFS.liveCoachMode;
  private blunderThresholdPct: 1 | 3 | 5 | 10 = DEFAULT_LOBBY_PREFS.blunderThresholdPct;
  private aiPace: AiPaceMode = DEFAULT_LOBBY_PREFS.aiPace;
  private discardControl: DiscardControlMode = DEFAULT_LOBBY_PREFS.discardControl;
  private assistHighlight = DEFAULT_LOBBY_PREFS.assistHighlight; // 도라 강조 · 바닥 동일패 · 대기패 남은 매수
  private showGenbutsu = DEFAULT_LOBBY_PREFS.showGenbutsu; // 리치 현물 초록 밑줄
  private showDangerBar = DEFAULT_LOBBY_PREFS.showDangerBar; // 손패 하단 방총 위험도 표시 (복기 뷰어 통일)
  private showTsumogiri = DEFAULT_LOBBY_PREFS.showTsumogiri; // 버림패 쯔모기리·테다시 음영 구분

  // Active match state
  private game: RiichiLiveGame | null = null;
  private aiPool = new LiveAiPool();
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
  private uiMinimal = true;
  private showScoreDiff = false;
  private peekBoardOnSettle = false;
  private coachLoading = false;
  private hoveredTile: string | null = null;
  private selectedHandIdx: number | null = null; // for 2-tap discard mode
  private currentCoachEval: HumanCoachEval | null = null;
  private lastCoachFeedback: LastCoachFeedback | null = null;
  private coachJudged = 0;
  private coachMatches = 0;
  private coachBlunders = 0;
  private matchToken = 0;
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
  private activeMemoText = '';
  private activeMemoTags = new Set<string>();
  private lastSavedBookmarkId: string | null = null;
  private bookmarkToastTimer: number | null = null;
  private bookmarkToastVisible = false;
  private endReviewSelectedVersions = new Set<string>();
  private tenpaiHelpOpen = false;
  private returnToViewerAfterPlayOn = false;
  private lastPlayOnOpts: {
    mode: GameMode;
    events: MjaiEvent[];
    seatNames: string[];
    humanSeat: number;
    matchLength?: MatchLength;
    preferredEngine?: 'prism' | 'review' | 'miai' | 'pxr' | 'lobby';
    preferredMiaiBot?: 'A' | 'B' | 'C' | 'H';
    reviewModelVersion?: string;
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
      if (typeof p.assistHighlight === 'boolean') this.assistHighlight = p.assistHighlight;
      if (typeof p.showGenbutsu === 'boolean') this.showGenbutsu = p.showGenbutsu;
      if (typeof p.showDangerBar === 'boolean') this.showDangerBar = p.showDangerBar;
      if (typeof p.showTsumogiri === 'boolean') this.showTsumogiri = p.showTsumogiri;
    } catch {
      // ignore corrupted prefs
    }
  }

  private saveLobbyPrefs(): void {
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
        coachModelKey: this.coachModelKey,
        liveCoachMode: this.liveCoachMode,
        blunderThresholdPct: this.blunderThresholdPct,
        aiPace: this.aiPace,
        discardControl: this.discardControl,
        assistHighlight: this.assistHighlight,
        showGenbutsu: this.showGenbutsu,
        showDangerBar: this.showDangerBar,
        showTsumogiri: this.showTsumogiri,
      };
      localStorage.setItem(PLAY_LOBBY_PREFS_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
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
    this.coachModelKey = DEFAULT_LOBBY_PREFS.coachModelKey;
    this.liveCoachMode = DEFAULT_LOBBY_PREFS.liveCoachMode;
    this.blunderThresholdPct = DEFAULT_LOBBY_PREFS.blunderThresholdPct;
    this.aiPace = DEFAULT_LOBBY_PREFS.aiPace;
    this.discardControl = DEFAULT_LOBBY_PREFS.discardControl;
    this.assistHighlight = DEFAULT_LOBBY_PREFS.assistHighlight;
    this.showGenbutsu = DEFAULT_LOBBY_PREFS.showGenbutsu;
    this.showDangerBar = DEFAULT_LOBBY_PREFS.showDangerBar;
    this.showTsumogiri = DEFAULT_LOBBY_PREFS.showTsumogiri;
    try {
      localStorage.removeItem(PLAY_LOBBY_PREFS_KEY);
    } catch {
      // ignore
    }
    this.syncPoolDefaults();
    this.render();
    this.cb.showToast('AI 대국 설정을 기본값으로 초기화했습니다.');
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

  private persistActiveCheckpoint(): void {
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
    this.render();
    void this.refreshSavedMatches();
  }

  unmount(): void {
    if (this.game && this.game.phase !== 'match_end') {
      this.persistActiveCheckpoint();
    }
    if (this.pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.pageHideHandler);
      this.pageHideHandler = null;
    }
    if (this.isFullscreen) {
      this.setFullscreen(false, true);
    }
    this.detachKeyHandler();
    this.detachFullscreenListener();
    this.disconnectBoardScaler();
    this.container = null;
  }

  destroyMatch(): void {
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
    playAudio.preloadVoices();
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
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape' && this.memoSheetOpen) {
          e.preventDefault();
          this.closeMemoSheet(true);
        }
        return;
      }
      if (e.key === 'Escape') {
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
        }
        return;
      }
      if (this.memoSheetOpen) return;

      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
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

  resumeFromMidGameReview(): void {
    if (!this.game || this.game.phase === 'match_end') return;
    this.pausedForMemo = false;
    this.memoSheetOpen = false;
    this.render();
    const token = ++this.matchToken;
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
    this.tenpaiHelpOpen = false;
    this.autoDiscard = false;
    this.coachJudged = entry.coachJudged;
    this.coachMatches = entry.coachMatches;
    this.coachBlunders = entry.coachBlunders;
    this.lastCoachFeedback = entry.lastFeedback;
    this.lastAudioRoundRef = restored.roundEvents[0] ?? null;
    this.lastAudioEventIdx = restored.roundEvents.length;
    this.lastDrawnAnimKey = '';
    this.persistActiveCheckpoint();
    this.cb.showToast('직전 판단 시점으로 되돌렸습니다.');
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
    this.lastCoachFeedback = null;
    this.coachJudged = 0;
    this.coachMatches = 0;
    this.coachBlunders = 0;
    this.undoStack = [];
    this.pausedForMemo = false;
    this.memoSheetOpen = false;
    this.bookmarkToastVisible = false;
    this.endReviewSelectedVersions.clear();
    this.tenpaiHelpOpen = false;
    this.returnToViewerAfterPlayOn = true;
    this.lastPlayOnOpts = {
      mode: opts.mode,
      events: opts.events.map((e) => ({ ...e })),
      seatNames: [...opts.seatNames],
      humanSeat: opts.humanSeat,
      matchLength: opts.matchLength,
      preferredEngine: opts.preferredEngine,
      preferredMiaiBot: opts.preferredMiaiBot,
      reviewModelVersion: opts.reviewModelVersion,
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
      });
      this.game = liveGame;
      this.lastAudioRoundRef = liveGame.roundEvents[0] ?? null;
      this.lastAudioEventIdx = liveGame.roundEvents.length;
      this.persistActiveCheckpoint();
      this.cb.showToast('선택한 국면부터 AI 대국을 이어서 시작합니다.');
      this.render();
      void this.driveGameLoop(token);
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
          const rowCap = Math.min(sw, 920);
          const meldReservePx = melds.length > 0 ? 18 : 0;
          const { hdW, mlW, compact } = computeHandTileWidths(
            Math.max(240, rowCap - meldReservePx),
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
    this.bookmarkToastVisible = false;
    this.endReviewSelectedVersions.clear();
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
      this.persistActiveCheckpoint();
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
    this.lastCoachFeedback = null;
    this.coachJudged = cp.coach_judged || 0;
    this.coachMatches = cp.coach_matches || 0;
    this.coachBlunders = cp.coach_blunders || 0;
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
      this.lastAudioRoundRef = restored.roundEvents[0] ?? null;
      this.lastAudioEventIdx = restored.roundEvents.length;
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
    // Wait for the quick top-to-bottom draw reveal animation to finish before painting coach bars
    const animRemMs = 155 - (performance.now() - this.lastDrawnAnimStartedAt);
    if (animRemMs > 0) {
      await this.sleep(animRemMs);
      if (token !== this.matchToken) return;
    }
    this.currentCoachEval = evalRes;
    this.render();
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
    while (token === this.matchToken && this.game) {
      const g = this.game;

      if (g.phase === 'round_end' || g.phase === 'match_end') {
        this.thinkingSeat = null;
        this.currentCoachEval = null;
        await this.aiPool.finishRound(`${g.roundNo}:${g.honba}`, g.roundEvents);
        void this.persistCurrentMatchHistory(g.phase === 'match_end');
        if (g.phase === 'match_end') {
          this.savedCheckpoint = null;
          void clearLiveMatchCheckpoint().catch(() => {});
        } else {
          this.persistActiveCheckpoint();
        }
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
            const delay = this.aiPace === 'instant' ? 15 : this.aiPace === 'fast' ? 50 : 100;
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
              const delay = this.aiPace === 'instant' ? 15 : this.aiPace === 'fast' ? 50 : 100;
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
        g.applyOwnAction(actor, chosen);
        this.thinkingSeat = null;
        if (await this.revealPendingHumanDrawIfNeeded(token)) {
          continue;
        }
        if (token !== this.matchToken) return;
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
          const t0 = performance.now();
          const { chosen, topCandidates } = await this.aiPool.chooseAction(
            s,
            `${g.roundNo}:${g.honba}`,
            g.roundEvents,
            legal,
          );
          if (token !== this.matchToken) return;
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
          g.submitReaction(s, chosen);
        }
        this.thinkingSeat = null;

        if (g.phase !== 'reaction') {
          if (await this.revealPendingHumanDrawIfNeeded(token)) {
            continue;
          }
          if (token !== this.matchToken) return;
          this.render();
          // Give player a crisp visual beat to register an AI Chi/Pon/Kan call before the follow-up discard starts
          if (g.phase === 'own_turn' && g.afterCall && g.currentActor !== this.humanSeat) {
            const postCallBeat =
              this.aiPace === 'instant'
                ? 0
                : this.aiPace === 'fast'
                  ? 110
                  : this.aiPace === 'normal'
                    ? 240
                    : this.aiPace === 'slow'
                      ? 420
                      : 320;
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
    if (!this.game || this.pausedForMemo) return;
    // Double-check strict riichi lock: when in riichi, only tsumogiri of the drawn tile is allowed for discards.
    if (
      this.game.phase === 'own_turn' &&
      this.game.currentActor === this.humanSeat &&
      this.game.riichi[this.humanSeat] &&
      action.kind === 'discard'
    ) {
      const curDrawn = this.game.afterCall ? null : this.game.drawnTile[this.humanSeat];
      if (!curDrawn || action.tile !== curDrawn || action.tsumogiri !== true) {
        return;
      }
    }
    const token = this.matchToken;
    this.pushUndoSnapshot();
    this.recordCoachFeedbackForAction(action);
    this.riichiSelectMode = false;
    this.callPickerKind = null;
    this.hoveredTile = null;
    this.selectedHandIdx = null;
    this.currentCoachEval = null;
    this.tenpaiHelpOpen = false;

    if (this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat) {
      this.game.applyOwnAction(this.humanSeat, action);
    } else if (this.game.phase === 'reaction') {
      this.game.submitReaction(this.humanSeat, action);
    }
    this.persistActiveCheckpoint();
    // Avoid double-rendering when human immediately transitions into their own turn (e.g. pass -> draw, kan -> rinshan)
    const immediatelyHumanTurn =
      this.game.phase === 'own_turn' && this.game.currentActor === this.humanSeat;
    if (!immediatelyHumanTurn) {
      this.render();
    }
    await this.driveGameLoop(token);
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
              ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-play-loading-return" style="margin-top:14px">← 패보 복기로 돌아가기</button>`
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
      if (et === 'reach') {
        sawReach = true;
        voiceToPlay = 'riichi';
      } else if (et === 'dahai') {
        sawDiscard = true;
      } else if (et === 'chi') {
        callSnap = true;
        voiceToPlay = 'chi';
      } else if (et === 'pon') {
        callSnap = true;
        voiceToPlay = 'pon';
      } else if (et === 'daiminkan' || et === 'ankan' || et === 'kakan') {
        callSnap = true;
        voiceToPlay = 'kan';
      } else if (et === 'kita' || et === 'nukidora') {
        callSnap = true;
        voiceToPlay = 'kita';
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
    const miaiCOpt = miaiOpts.find((o) => o.bot === 'C');
    const miaiHOpt = miaiOpts.find((o) => o.bot === 'H');
    const distinctEngines = Array.from(new Set(opts.map((o) => o.model.engine)));
    const quickFillHtml =
      opts.length > 0
        ? `
          <div class="pr-play-quickfill">
            <span class="pr-play-qf-lbl">빠른 프리셋</span>
            <div class="pr-play-mchip-wrap">
              <div class="pr-play-mchip-row">
                <button type="button" class="pr-play-mchip${allMatchKey('random') ? ' is-active' : ''}" data-play-fill-all="random">전부 랜덤</button>
                <button type="button" class="pr-play-mchip" id="pr-play-bots-shuffle">랜덤 조합</button>
                ${
                  miaiOpts.length >= 2
                    ? `<button type="button" class="pr-play-mchip is-miai" id="pr-play-fill-miai-mix">A·B·C 혼합</button>`
                    : ''
                }
                ${
                  miaiCOpt
                    ? `<button type="button" class="pr-play-mchip is-miai${allMatchKey(miaiCOpt.key) ? ' is-active' : ''}" data-play-fill-all="${esc(miaiCOpt.key)}">전원 Miai C</button>`
                    : ''
                }
                ${
                  miaiHOpt
                    ? `<button type="button" class="pr-play-mchip is-miai${allMatchKey(miaiHOpt.key) ? ' is-active' : ''}" data-play-fill-all="${esc(miaiHOpt.key)}">전원 Miai H</button>`
                    : ''
                }
                ${
                  distinctEngines.length >= 2
                    ? `<button type="button" class="pr-play-mchip is-prism" id="pr-play-fill-multi-engine">다중 AI 혼합</button>`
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

    this.container.innerHTML = `
      <section class="pr-card pr-play-lobby">
        <div class="pr-card-head">
          <h2>AI 실시간 대국</h2>
          <button type="button" class="pr-btn pr-btn-sm" id="pr-play-reset-prefs" title="대국 설정 및 AI 조합을 기본값으로 초기화">초기화</button>
        </div>
        <p class="pr-muted" style="font-size:0.82rem;margin:-4px 0 12px">내 기기에 저장된 AI로 서버 연결 없이 바로 대국할 수 있어요.</p>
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
                <strong>방총 위험도 표시</strong>
                <span class="pr-muted">손패 하단에 복기 화면과 동일한 패별 방총률(%)·위험도 바 표시</span>
              </div>
              <input type="checkbox" id="pr-play-danger-bar"${this.showDangerBar ? ' checked' : ''} />
            </label>
            <label class="pr-play-assist-row">
              <div>
                <strong>쯔모기리·테다시 구분</strong>
                <span class="pr-muted">버림패 음영과 직전 타패 쯔/테 표기로 쯔모기리·테다시 구분</span>
              </div>
              <input type="checkbox" id="pr-play-tsumogiri"${this.showTsumogiri ? ' checked' : ''} />
            </label>
          </div>
        </div>

        <div class="pr-play-start-row">
          <span class="pr-muted" style="font-size:0.84rem">대국 기록은 자동으로 비트 압축 저장되며, 언제든 AI 복기 화면으로 넘길 수 있습니다.</span>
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

    const fillAllSlots = (keys: [string, string, string]) => {
      if (this.assignMode === 'random') {
        this.randomBotKeys = [keys[0], keys[1], keys[2]];
      } else {
        this.customSeatKeys = { kamicha: keys[0], toimen: keys[1], shimocha: keys[2] };
      }
      this.saveLobbyPrefs();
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
      const a = miaiOpts.find((o) => o.bot === 'A') ?? miaiOpts[0];
      const b = miaiOpts.find((o) => o.bot === 'B') ?? miaiOpts[1 % miaiOpts.length];
      const c = miaiOpts.find((o) => o.bot === 'C') ?? miaiOpts[2 % miaiOpts.length];
      fillAllSlots([a.key, b.key, c.key]);
    });
    document.getElementById('pr-play-fill-multi-engine')?.addEventListener('click', () => {
      const miaiPick = miaiOpts.find((o) => o.bot === 'B') ?? miaiOpts[0];
      const prismPick = opts.find((o) => o.model.engine === 'prism');
      const pxrPick = opts.find((o) => o.model.engine === 'pxr');
      const pool = [miaiPick, prismPick, pxrPick].filter((x): x is LiveAiOption => Boolean(x));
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
    document.getElementById('pr-play-assist-hl')?.addEventListener('change', (e) => {
      this.assistHighlight = (e.target as HTMLInputElement).checked;
      this.saveLobbyPrefs();
    });
    document.getElementById('pr-play-genbutsu')?.addEventListener('change', (e) => {
      this.showGenbutsu = (e.target as HTMLInputElement).checked;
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
    document.getElementById('pr-play-goto-models')?.addEventListener('click', () => {
      this.cb.onGoToModels();
    });
    document.getElementById('pr-play-start-btn')?.addEventListener('click', () => {
      void this.startMatch();
    });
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
            const k = tileKind(r.tile);
            const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(r.tile));
            const isSame = this.assistHighlight && hiKind >= 0 && k === hiKind;
            const cls = [
              r.riichi ? 'is-riichi' : '',
              this.showTsumogiri && r.tsumogiri ? 'is-tsumogiri' : '',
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

    // Track the most recent discard (unclaimed river tile) so the player always sees what was just discarded
    let latestDiscardActor = -1;
    let latestDiscardTile = '';
    let latestDiscardTsumogiri = false;
    let latestDiscardUnclaimed = false;
    for (let i = g.roundEvents.length - 1; i >= 0; i--) {
      const ev = g.roundEvents[i];
      if (!ev) continue;
      if (ev.type === 'dahai' && typeof ev.pai === 'string') {
        const actSeat = Number(ev.actor ?? -1);
        const rvArr = g.rivers[actSeat] || [];
        const lastRv = rvArr[rvArr.length - 1];
        latestDiscardActor = actSeat;
        latestDiscardTile = ev.pai;
        latestDiscardTsumogiri = Boolean(ev.tsumogiri);
        latestDiscardUnclaimed = Boolean(lastRv && !lastRv.called);
        break;
      }
      if (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') {
        // Most recent event was a call; still inspect earlier dahai only for banner, not unclaimed river highlight
        break;
      }
    }
    if (g.reactionTrigger?.kind === 'dahai') {
      latestDiscardActor = g.reactionTrigger.actor;
      latestDiscardTile = g.reactionTrigger.tile;
      latestDiscardUnclaimed = true;
    }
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
    const humanLegal = pendingHideDraw ? [] : g.getLegalActions(h);
    const isHumanOwnTurn = !pendingHideDraw && g.phase === 'own_turn' && g.currentActor === h;
    const isHumanReact = !pendingHideDraw && g.phase === 'reaction' && humanLegal.length > 0;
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

    // Build pinwheel seat groups (exact .rv-board layout from review viewer!)
    const callGlowKind: '' | 'call' | 'ron' = isHumanReact
      ? (humanLegal.some((a) => a.kind === 'ron') ? 'ron' : 'call')
      : '';
    const seatGroupsHtml = seatSlots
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
        const seatKitaHtml =
          kitaCnt > 0
            ? `<span class="rv-kita-meld is-seat-pocket${isSelf ? ' is-self-pocket' : ''}${visRiverLen > 18 ? ' is-row3-overflow' : ''}" title="北×${kitaCnt}">${renderViewerTile('N', 'opp')}<span class="rv-kita-mul">×<b>${kitaCnt}</b></span></span>`
            : '';
        let oppLineHtml = '';
        if (!isSelf) {
          const oppTiles = g.hands[s] || [];
          const revealOppHand =
            (g.phase === 'round_end' || g.phase === 'match_end') &&
            Boolean(
              g.lastSettlement?.tenpaiSeats?.includes(s) ||
                g.lastSettlement?.winners?.some((w) => w.seat === s),
            );
          const concHtml = oppTiles
            .map((t, ti) =>
              renderViewerTile(
                revealOppHand ? t : 'back',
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
    const hasAnyHandDealIn =
      this.showDangerBar &&
      isHumanOwnTurn &&
      hand.some((t) => {
        const v = lookupTileDealIn(t);
        return v != null && v >= 0.01;
      });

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

    // Self hand tiles inside `.rv-self-bar` (exact review viewer look!)
    const inRiichiLock = g.riichi[h];
    const handHtml = hand
      .map((t, idx) => {
        const isDrawn = idx === drawnIdx;
        const isDrawnAnim = isDrawn && shouldAnimateDraw;
        // Strict riichi lock: once in riichi, ONLY the drawn tile (`isDrawn`) can be clicked or drag-discarded!
        const canClick = this.riichiSelectMode
          ? !inRiichiLock && riichiTiles.has(t)
          : isHumanOwnTurn && (!inRiichiLock || isDrawn) && discardTiles.has(t);
        const canReorder = !this.autoSort && !isDrawn;
        const k = tileKind(t);
        const isTenpai = isHumanOwnTurn && !inRiichiLock && waitAnalysisMap.has(t);
        const isDora = this.assistHighlight && (doraKinds.has(k) || isRedTile(t));
        const isGenbutsu = this.showGenbutsu && genbutsuKinds.has(k);
        const isSelected = this.selectedHandIdx === idx;

        // Live probability bar above tile when liveCoachMode === 'always'
        const prob = liveProbByTile.get(t) ?? liveProbByTile.get(t.replace('r', '')) ?? 0;
        const probPct = Math.round(prob * 100);
        const barH = probPct >= 1 ? Math.max(2, Math.round(Math.min(1, prob) * 34)) : 0;
        const isBest = Boolean(liveBestTile && liveBestTile === t);
        const barHtml =
          this.liveCoachMode === 'always'
            ? isHumanOwnTurn
              ? `<span class="pr-play-prob-bar${isBest ? ' is-best' : ''}">${probPct >= 1 ? `<span class="pr-play-prob-lbl">${probPct}%</span>` : ''}<span class="pr-play-prob-fill" style="height:${barH}px"></span></span>`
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

        const renderedTile = renderViewerTile(t, 'hd', tileCls);
        const tileInner = isDrawn
          ? `<span class="pr-play-draw-clip">${renderedTile}</span>`
          : renderedTile;

        return `
          <button
            type="button"
            class="pr-play-hand-btn${isDrawn ? ' is-drawn' : ''}${isDrawnAnim ? ' is-drawn-anim' : ''}${canClick ? ' is-clickable' : ' is-dim'}${canReorder ? ' is-manual-reorderable' : ''}${this.riichiSelectMode && canClick ? ' is-riichi-cand' : ''}${isTenpai ? ' is-tenpai-cand' : ''}${isGenbutsu ? ' is-genbutsu' : ''}${isSelected ? ' is-selected' : ''}${isBest && this.liveCoachMode === 'always' && isHumanOwnTurn ? ' is-ai-best' : ''}"
            data-play-hand-idx="${idx}"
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
          : renderExhaustiveDrawSettlementHtml(st, seatLabel, pnum, doraKinds, h);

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

      const liveModelOpts = buildLiveAiOptions(this.cb.getModels(), g.mode);
      if (g.phase === 'match_end' && this.endReviewSelectedVersions.size === 0 && liveModelOpts.length > 0) {
        const preferred =
          liveModelOpts.find((o) => this.coachOptActive && o.modelVersion === this.coachOptActive.modelVersion) ??
          liveModelOpts.find((o) => o.model.engine === 'miai' && o.bot === 'B') ??
          liveModelOpts[0];
        if (preferred) this.endReviewSelectedVersions.add(preferred.modelVersion);
        const prismOpt = liveModelOpts.find((o) => o.model.engine === 'prism');
        if (prismOpt) this.endReviewSelectedVersions.add(prismOpt.modelVersion);
        const pxrOpt = liveModelOpts.find((o) => o.model.engine === 'pxr');
        if (pxrOpt) this.endReviewSelectedVersions.add(pxrOpt.modelVersion);
      }
      const matchEndTrainerSummaryHtml =
        g.phase === 'match_end'
          ? (() => {
              const liveStatsHtml =
                this.coachJudged > 0
                  ? (() => {
                      const matchRate = Math.round((this.coachMatches / this.coachJudged) * 100);
                      const inaccCnt = Math.max(0, this.coachJudged - this.coachMatches - this.coachBlunders);
                      return `
                        <div class="pr-play-end-stats">
                          <span class="pr-play-es-chip">판단 <b>${this.coachJudged}</b>회</span>
                          <span class="pr-play-es-chip is-ok">일치 <b>${matchRate}%</b></span>
                          <span class="pr-play-es-chip is-warn">불일치 <b>${inaccCnt}</b></span>
                          <span class="pr-play-es-chip is-bad">악수 <b>${this.coachBlunders}</b></span>
                        </div>
                      `;
                    })()
                  : '';
              const modelPickHtml =
                liveModelOpts.length > 0
                  ? `
                    <div class="pr-play-end-models">
                      <div class="pr-play-end-models-hd">
                        <span>복기할 모델 선택</span>
                        <div class="pr-play-end-models-acts">
                          <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-pick-core">주요 3종</button>
                          <button type="button" class="pr-btn pr-btn-sm" id="pr-play-end-pick-all">전체</button>
                        </div>
                      </div>
                      <div class="pr-play-end-mchips">
                        ${liveModelOpts
                          .map((o) => {
                            const sel = this.endReviewSelectedVersions.has(o.modelVersion);
                            const engCls =
                              o.model.engine === 'prism'
                                ? 'is-prism'
                                : o.model.engine === 'pxr'
                                  ? 'is-pxr'
                                  : 'is-miai';
                            return `<button type="button" class="pr-play-mchip ${engCls}${sel ? ' is-active' : ''}" data-play-end-mv="${esc(o.modelVersion)}">${sel ? '✓ ' : ''}${esc(o.shortLabel)}</button>`;
                          })
                          .join('')}
                      </div>
                    </div>
                  `
                  : '';
              return `${liveStatsHtml}${modelPickHtml}`;
            })()
          : '';
      const selectedEndCount = this.endReviewSelectedVersions.size;

      if (this.peekBoardOnSettle) {
        overlayHtml = `
          <div class="pr-play-peek-bar">
            <span>${esc(st.kind === 'ryukyoku' ? (st.reason || '유국') : '국 종료')} · 탁자 확인 중</span>
            <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-play-peek-toggle">결과창 다시 열기</button>
            ${g.phase === 'round_end' ? `<button type="button" class="pr-btn pr-btn-sm" id="pr-play-next-round">다음 국 →</button>` : ''}
          </div>
        `;
      } else {
        overlayHtml = `
          <div class="pr-play-overlay${st.kind === 'ryukyoku' ? ' is-clear-bg' : ''}">
            <div class="pr-play-dialog">
              <div class="pr-play-dialog-head">
                <h3>${g.phase === 'match_end' ? '대국 종료 · 최종 결과' : `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국 결과`}</h3>
                <button type="button" class="pr-btn pr-btn-sm" id="pr-play-peek-toggle" title="결과창을 접고 탁자 위 공개된 손패를 확인합니다">탁자 보기</button>
              </div>
              ${winBlocks}
              ${doraSettleHtml}
              <div class="pr-play-sc-table">${scoresHtml}</div>
              ${matchEndTrainerSummaryHtml}
              <div class="pr-play-dialog-acts">
                ${
                  g.phase === 'match_end'
                    ? `
                      ${
                        this.returnToViewerAfterPlayOn
                          ? `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-return-viewer">← 아까 패보로 돌아가기</button>`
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
                    `
                    : `<button type="button" class="pr-btn pr-btn-primary" id="pr-play-next-round">다음 국 →</button>`
                }
              </div>
            </div>
          </div>
        `;
      }
    }

    const roundLabel = `${BAKAZE_KO[g.bakaze] || g.bakaze}${g.kyokuNum}국`;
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

    const isMobileLike =
      isAndroidNativeApp() ||
      (typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches));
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
    const relPosShort = (s: number): string => {
      if (s === h) return '나';
      const rel = (s - h + pnum) % pnum;
      if (pnum === 3) return rel === 1 ? '하가' : '상가';
      return rel === 1 ? '하가' : rel === 2 ? '대면' : '상가';
    };
    const lastDiscardPillHtml =
      latestDiscardTile && latestDiscardActor >= 0
        ? `<span class="pr-play-last-disc${this.showTsumogiri && latestDiscardTsumogiri ? ' is-tsumogiri' : ''}" title="직전 타패 · ${esc(relPosShort(latestDiscardActor))}${this.showTsumogiri ? ` (${latestDiscardTsumogiri ? '쯔모기리' : '테다시'})` : ''}"><span class="pr-play-ld-who">${esc(relPosShort(latestDiscardActor))}</span>${renderViewerTile(latestDiscardTile, 'sm')}${this.showTsumogiri ? `<span class="pr-play-ld-tag">${latestDiscardTsumogiri ? '쯔' : '테'}</span>` : ''}</span>`
        : '';

    const sfxMuted = playAudio.isSfxMuted();
    const sfxPct = Math.round(playAudio.getSfxVolume() * 100);
    const voiceMuted = playAudio.isVoiceMuted();
    const voicePct = Math.round(playAudio.getVoiceVolume() * 100);
    const allMuted = playAudio.isAllMuted();
    const mkSpeakerSvg = (muted: boolean) =>
      muted
        ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
        : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
    const sfxIconSvg = mkSpeakerSvg(sfxMuted || sfxPct === 0);
    const voiceIconSvg = mkSpeakerSvg(voiceMuted || voicePct === 0);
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

    const quitBtnLabel = this.returnToViewerAfterPlayOn ? '← 패보 복기' : '종료';
    const playMinStripHtml = this.uiMinimal
      ? `
        <div class="pr-play-min-strip" role="toolbar" aria-label="AI 대국 빠른 도구">
          <div class="pr-play-min-group is-left">
            <button type="button" class="miai-corner-btn ${this.returnToViewerAfterPlayOn ? 'is-active' : 'is-danger'}" data-play-quit-btn="1" title="${this.returnToViewerAfterPlayOn ? '아까 보던 패보 복기 화면으로 돌아가기' : '대국 종료'}">${quitBtnLabel}</button>
            <button type="button" class="miai-corner-btn" data-play-review-btn="1" ${!canMidGameReview ? 'disabled' : ''} title="지금까지 수순 중간 복기">복기</button>
            <button type="button" class="miai-corner-btn" data-play-undo-btn="1" ${undoCount === 0 ? 'disabled' : ''} title="직전 판단으로 무르기 (Z)"><span class="pr-min-hide-sm">↶ </span>무르기</button>
            <button type="button" class="miai-corner-btn is-star-btn" data-play-bm-btn="1" title="1탭 국면 저장 (S) · 길게 눌러 메모">★</button>
            ${lastDiscardPillHtml}
          </div>
          <div class="pr-play-min-group is-right">
            ${
              hasAnyCoachModel
                ? `<button type="button" class="miai-corner-btn${this.liveCoachMode !== 'off' ? ' is-active' : ''}" data-play-toggle-ai-btn="1" title="실시간 AI 전환 (A: OFF → 직후 → 상시)"><span class="pr-min-hide-sm">${aiModeCycleLabel}</span><span class="pr-min-show-sm">${aiModeCompactLabel}</span></button>
                   <button type="button" class="miai-corner-btn${this.showDangerBar ? ' is-active' : ''}" data-play-toggle-danger-btn="1" title="패별 방총 위험도 켜기/끄기">위험도</button>`
                : ''
            }
            <button type="button" class="miai-corner-btn is-icon-btn${!allMuted ? ' is-active' : ''}" data-play-mute-all="1" title="${allMuted ? '전체 음소거 해제' : '전체 음소거'}" aria-label="${allMuted ? '전체 음소거 해제' : '전체 음소거'}">${allMuteIconSvg}</button>
            <button type="button" class="miai-corner-btn is-orient-btn${this.isFullscreen ? ' is-active' : ''}" data-play-fs-btn="1" title="${esc(fsBtnLabel)}">${fsIconSvg}<span>${esc(fsShortLabel)}</span></button>
            <button type="button" class="miai-corner-btn is-uimode" data-play-toggle-uimode="1" title="상세 UI로 전환">상세<span class="pr-min-hide-sm"> UI</span></button>
          </div>
        </div>
      `
      : '';

    this.container.innerHTML = `
      <div class="pr-viewer-wrap pr-play-room-wrap${this.uiMinimal ? ' is-play-minimal' : ''}">
        <div class="rv-room pr-play-rv-room${this.uiMinimal ? ' is-ui-minimal' : ''}">
          <div class="rv-table-pane">
            ${playMinStripHtml}
            <div class="rv-table-head pr-play-rv-head">
              <div class="rv-head-left">
                ${
                  this.returnToViewerAfterPlayOn
                    ? `<button type="button" class="pr-btn pr-btn-sm pr-btn-primary" data-play-quit-btn="1" title="아까 보던 패보 복기 화면으로 돌아가기">← 패보 복기로</button>`
                    : ''
                }
                <strong>${esc(roundLabel)}${g.honba > 0 ? ` ${g.honba}본장` : ''}</strong>
                <span class="pr-pill">${g.mode.toUpperCase()}</span>
                <span class="pr-muted pr-play-head-wall" style="font-size:0.8rem">남은 패 ${g.remainingWall + (pendingHideDraw ? 1 : 0)}장</span>
                <span class="pr-play-head-dora" title="${esc(headerDoraTip)}"><span class="pr-muted" style="font-size:0.75rem">도라표시패</span>${headerDoraHtml}</span>
                ${lastDiscardPillHtml}
              </div>
              <div class="rv-head-right">
                <span class="pr-play-vol-inline${sfxMuted ? ' is-muted' : ''}">
                  <button type="button" class="pr-play-tog${!sfxMuted ? ' is-on' : ''}" data-play-mute-sfx="1" aria-pressed="${sfxMuted ? 'true' : 'false'}" title="${sfxMuted ? `효과음 음소거 해제 (${sfxPct}%)` : `효과음 음소거 (${sfxPct}%)`}">${sfxIconSvg}<span>효과</span></button>
                  <input type="range" class="pr-play-vol-slider" data-play-sfx-slider="1" min="0" max="100" value="${sfxPct}" ${sfxMuted ? 'disabled' : ''} aria-label="효과음 볼륨" title="효과음 ${sfxPct}%" />
                </span>
                <span class="pr-play-vol-inline${voiceMuted ? ' is-muted' : ''}">
                  <button type="button" class="pr-play-tog${!voiceMuted ? ' is-on' : ''}" data-play-mute-voice="1" aria-pressed="${voiceMuted ? 'true' : 'false'}" title="${voiceMuted ? `음성 음소거 해제 (${voicePct}%)` : `음성 음소거 (${voicePct}%)`}">${voiceIconSvg}<span>음성</span></button>
                  <input type="range" class="pr-play-vol-slider" data-play-voice-slider="1" min="0" max="100" value="${voicePct}" ${voiceMuted ? 'disabled' : ''} aria-label="음성 볼륨" title="음성 ${voicePct}%" />
                </span>
                <button type="button" class="pr-play-tog" data-play-undo-btn="1" ${undoCount === 0 ? 'disabled' : ''} title="직전 판단으로 무르기 (Z)">↶ 무르기</button>
                <button type="button" class="pr-play-tog" data-play-bm-btn="1" title="1탭 국면 저장 (S) · 길게 눌러 메모">★ 저장</button>
                <button type="button" class="pr-play-tog" data-play-toggle-uimode="1" title="단순 UI로 전환">단순 UI</button>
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

            <div class="rv-table-stage pr-play-stage">
              ${bookmarkToastHtml}
              <div class="rv-board-outer" id="pr-play-board-outer">
                <div class="rv-board">
                  ${seatGroupsHtml}
                  <div class="rv-center-box${this.showScoreDiff ? ' is-diff-pinned' : ''}" id="pr-play-center-box" title="클릭: 점수 차이 표시 전환">
                    <div class="rv-center-core pr-play-center-core">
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
                      <div class="rv-dora-row pr-play-dora-row" aria-label="도라표시패">${doraSlots.join('')}</div>
                    </div>
                    ${compassEdgesHtml}
                  </div>
                  ${seatPlatesHtml}
                </div>
              </div>

              <div class="rv-self-bar pr-play-self-bar${hasAnyHandDealIn ? ' has-dealin-under' : ''}" id="pr-play-self-bar">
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
                  </div>
                </div>
                <div class="pr-play-action-tray">
                  ${waitPreviewHtml}
                  <div class="pr-play-action-bar">${actionBarHtml}</div>
                </div>
                <div class="rv-self-row pr-play-self-row">
                  <div class="rv-self-tiles pr-play-self-tiles">${handHtml}</div>
                  ${selfMeldsHtml || selfKitaHtml ? `<div class="rv-self-melds">${selfMeldsHtml}${selfKitaHtml}</div>` : ''}
                  ${tenpaiHelpBtnHtml}
                </div>
              </div>

              ${overlayHtml}
              ${memoSheetHtml}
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
              <div class="pr-play-dock-row">
                <span>효과음</span>
                <div class="pr-play-vol-dock${sfxMuted ? ' is-muted' : ''}">
                  <button type="button" class="pr-play-tog${!sfxMuted ? ' is-on' : ''}" data-play-mute-sfx="1" aria-pressed="${sfxMuted ? 'true' : 'false'}" title="${sfxMuted ? '효과음 음소거 해제' : '효과음 음소거'}">${sfxIconSvg}</button>
                  <input type="range" class="pr-play-vol-slider" data-play-sfx-slider="1" min="0" max="100" value="${sfxPct}" ${sfxMuted ? 'disabled' : ''} aria-label="효과음 볼륨" />
                  <span class="pr-play-vol-pct" data-play-sfx-pct="1">${sfxPct}%</span>
                </div>
              </div>
              <div class="pr-play-dock-row">
                <span>발성 음성</span>
                <div class="pr-play-vol-dock${voiceMuted ? ' is-muted' : ''}">
                  <button type="button" class="pr-play-tog${!voiceMuted ? ' is-on' : ''}" data-play-mute-voice="1" aria-pressed="${voiceMuted ? 'true' : 'false'}" title="${voiceMuted ? '음성 음소거 해제' : '음성 음소거'}">${voiceIconSvg}</button>
                  <input type="range" class="pr-play-vol-slider" data-play-voice-slider="1" min="0" max="100" value="${voicePct}" ${voiceMuted ? 'disabled' : ''} aria-label="음성 볼륨" />
                  <span class="pr-play-vol-pct" data-play-voice-pct="1">${voicePct}%</span>
                </div>
              </div>
              <div class="pr-play-dock-toggles">
                <button type="button" class="pr-play-tog${this.assistHighlight ? ' is-on' : ''}" id="pr-play-tog-assist">작혼 어시스트</button>
                <button type="button" class="pr-play-tog${this.showGenbutsu ? ' is-on' : ''}" id="pr-play-tog-genbutsu">리치 현물</button>
                <button type="button" class="pr-play-tog${this.showDangerBar ? ' is-on' : ''}" id="pr-play-tog-danger" ${!hasAnyCoachModel ? 'disabled' : ''}>방총 위험도</button>
                <button type="button" class="pr-play-tog${this.showTsumogiri ? ' is-on' : ''}" id="pr-play-tog-tsumogiri" title="버림패 쯔모기리·테다시 음영 구분 켜기/끄기">쯔·테 구분</button>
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
    document.getElementById('pr-play-tog-autosort')?.addEventListener('click', () => {
      this.setAutoSort(!this.autoSort);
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
    document.getElementById('pr-play-tog-tsumogiri-mob')?.addEventListener('click', () => {
      this.showTsumogiri = !this.showTsumogiri;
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
    this.container.querySelectorAll<HTMLInputElement>('[data-play-sfx-slider]').forEach((sl) =>
      sl.addEventListener('input', () => {
        const pct = Number(sl.value);
        playAudio.setSfxVolume(pct / 100);
        this.container?.querySelectorAll<HTMLInputElement>('[data-play-sfx-slider]').forEach((o) => {
          if (o !== sl) o.value = String(pct);
        });
        this.container?.querySelectorAll<HTMLElement>('[data-play-sfx-pct]').forEach((el) => {
          el.textContent = `${pct}%`;
        });
      }),
    );
    this.container.querySelectorAll<HTMLInputElement>('[data-play-voice-slider]').forEach((sl) =>
      sl.addEventListener('input', () => {
        const pct = Number(sl.value);
        playAudio.setVoiceVolume(pct / 100);
        this.container?.querySelectorAll<HTMLInputElement>('[data-play-voice-slider]').forEach((o) => {
          if (o !== sl) o.value = String(pct);
        });
        this.container?.querySelectorAll<HTMLElement>('[data-play-voice-pct]').forEach((el) => {
          el.textContent = `${pct}%`;
        });
      }),
    );
    document.getElementById('pr-play-tog-assist')?.addEventListener('click', () => {
      this.assistHighlight = !this.assistHighlight;
      this.saveLobbyPrefs();
      this.render();
    });
    document.getElementById('pr-play-tog-genbutsu')?.addEventListener('click', () => {
      this.showGenbutsu = !this.showGenbutsu;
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
        this.openCurrentMatchForReview({ midGame: g.phase !== 'match_end' });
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
    document.getElementById('pr-play-tenpai-q-btn')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.tenpaiHelpOpen = !this.tenpaiHelpOpen;
      this.render();
    });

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
      const waitHtml = isHumanOwnTurn
        ? formatWaitTrayHtml(tile ? waitAnalysisMap.get(tile) ?? null : null)
        : this.tenpaiHelpOpen && currentWaitAnalysis
          ? formatWaitTrayHtml(currentWaitAnalysis, '텐파이')
          : '';
      if (waitHtml) {
        const tmp = document.createElement('div');
        tmp.innerHTML = waitHtml;
        if (tmp.firstElementChild) tray.prepend(tmp.firstElementChild);
      }
    };

    const doubleTap = this.usesDoubleTap();
    const selfTilesWrap = this.container.querySelector<HTMLElement>('.pr-play-self-tiles');
    const stageEl = this.container.querySelector<HTMLElement>('.pr-play-stage');
    const handBtns = Array.from(
      this.container.querySelectorAll<HTMLButtonElement>('[data-play-hand-tile]'),
    );

    const executeHandDiscard = (tile: string, idx: number, isDrawnClick: boolean) => {
      // Strict riichi double-check: in riichi only drawn tile may be discarded (tsumogiri).
      if (g.riichi[h] && !isDrawnClick) return;
      if (this.riichiSelectMode) {
        if (g.riichi[h]) return;
        const act = humanLegal.find((a) => a.kind === 'riichi' && a.tile === tile);
        if (act) void this.handleHumanAction({ ...act, tsumogiri: isDrawnClick });
      } else {
        const act = humanLegal.find((a) => a.kind === 'discard' && a.tile === tile);
        if (act) void this.handleHumanAction({ ...act, tsumogiri: g.riichi[h] ? true : isDrawnClick });
      }
    };

    const setHoverTile = (tile: string | null) => {
      if (this.hoveredTile === tile) return;
      this.hoveredTile = tile;
      const eff = tile ?? (this.selectedHandIdx !== null ? hand[this.selectedHandIdx] ?? null : null);
      updateSameHighlight(eff ? tileKind(eff) : -1);
      updateWaitTray(eff);
    };

    // Smooth 60fps pointer controller:
    //  - Hover / scrub ("드르륵") across own hand highlights matching table tiles EVEN during opponents' turns
    //  - Drag UPWARD onto table -> smooth drag-and-drop discard (with strict riichi lock!)
    //  - Drag HORIZONTALLY when autoSort is OFF -> smooth 60fps manual reorder (수동 리패)
    let suppressNextClick = false;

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
        setHoverTile(tile);
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const pointerId = downEv.pointerId;

        const concealedBtns = handBtns.filter((b) => b.dataset.playCanReorder === '1');
        const reorderStartIdx = concealedBtns.indexOf(btn);
        const rects = concealedBtns.map((b) => b.getBoundingClientRect());
        const stepW =
          rects.length >= 2
            ? Math.max(18, rects[1].left - rects[0].left)
            : Math.max(18, btn.getBoundingClientRect().width + 2);

        let mode: 'idle' | 'scrub' | 'reorder' | 'discard' = 'idle';
        let targetReorderIdx = reorderStartIdx;
        let lastDx = 0;
        let lastDy = 0;
        let rafId = 0;
        const DISCARD_ENTER_Y = -36;
        const DISCARD_COMMIT_Y = -46;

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
          if (mode === 'discard') {
            btn.style.transform = `translate3d(${lastDx}px, ${lastDy}px, 0) scale(1.08)`;
            const ready = lastDy <= DISCARD_COMMIT_Y;
            btn.classList.toggle('is-drag-discard-ready', ready);
            stageEl?.classList.toggle('is-drag-drop-active', ready);
          } else if (mode === 'reorder') {
            btn.style.transform = `translate3d(${lastDx}px, -6px, 0) scale(1.05)`;
            btn.classList.remove('is-drag-discard-ready');
            stageEl?.classList.remove('is-drag-drop-active');
            const rawTarget = reorderStartIdx + Math.round(lastDx / stepW);
            const clamped = Math.max(0, Math.min(concealedBtns.length - 1, rawTarget));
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
            if (dist < 6) return;
            suppressNextClick = true;
            if (canClick && dy <= DISCARD_ENTER_Y && Math.abs(dy) >= Math.abs(dx) * 0.7) {
              mode = 'discard';
              btn.classList.add('is-dragging');
            } else if (canReorder && reorderStartIdx >= 0 && Math.abs(dx) >= Math.abs(dy) * 0.6) {
              mode = 'reorder';
              btn.classList.add('is-dragging');
            } else if (canClick && dy < -14 && !canReorder) {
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
          }

          if (!rafId) rafId = window.requestAnimationFrame(applyFrame);
        };

        const finish = (ev: PointerEvent, cancelled: boolean) => {
          if (ev.pointerId !== pointerId) return;
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          if (rafId) {
            window.cancelAnimationFrame(rafId);
            rafId = 0;
          }
          stageEl?.classList.remove('is-drag-drop-active');
          btn.classList.remove('is-drag-discard-ready');

          if (mode === 'discard') {
            btn.classList.remove('is-dragging');
            if (!cancelled && canClick && lastDy <= DISCARD_COMMIT_Y) {
              btn.style.transform = '';
              executeHandDiscard(tile, idx, isDrawnTile);
            } else {
              btn.classList.add('is-drag-snapback');
              btn.style.transform = '';
              setTimeout(() => btn.classList.remove('is-drag-snapback'), 170);
            }
          } else if (mode === 'reorder') {
            btn.classList.remove('is-dragging');
            clearSiblingShifts();
            btn.style.transform = '';
            if (
              !cancelled &&
              reorderStartIdx >= 0 &&
              targetReorderIdx >= 0 &&
              targetReorderIdx !== reorderStartIdx &&
              targetReorderIdx < this.manualHandOrder.length
            ) {
              const [moved] = this.manualHandOrder.splice(reorderStartIdx, 1);
              this.manualHandOrder.splice(targetReorderIdx, 0, moved);
              this.render();
            }
          } else if (mode === 'scrub') {
            if (ev.pointerType !== 'mouse') setHoverTile(null);
          }

          if (suppressNextClick) {
            setTimeout(() => {
              suppressNextClick = false;
            }, 0);
          }
        };

        const onUp = (ev: PointerEvent) => finish(ev, false);
        const onCancel = (ev: PointerEvent) => finish(ev, true);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });

      btn.addEventListener('click', () => {
        if (suppressNextClick || !canClick) return;
        if (doubleTap && this.selectedHandIdx !== idx) {
          this.selectedHandIdx = idx;
          this.render();
          return;
        }
        executeHandDiscard(tile, idx, isDrawnTile);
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

    // Settlement / Match-end buttons
    document.getElementById('pr-play-peek-toggle')?.addEventListener('click', () => {
      this.peekBoardOnSettle = !this.peekBoardOnSettle;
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
      this.game.advanceToNextRound();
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
      const miaiB = optsNow.find((o) => o.model.engine === 'miai' && o.bot === 'B') ?? optsNow.find((o) => o.model.engine === 'miai');
      const prism = optsNow.find((o) => o.model.engine === 'prism');
      const pxr = optsNow.find((o) => o.model.engine === 'pxr');
      [miaiB, prism, pxr].forEach((x) => {
        if (x) this.endReviewSelectedVersions.add(x.modelVersion);
      });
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
