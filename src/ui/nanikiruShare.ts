/**
 * Client-side high-DPI Nanikiru (何切る) & AI Result PNG image generator
 * with live preview, bar-model selector, nickname masking, clipboard copy & PNG download.
 */

import { getSavedLang, translateDomTree, translateText } from './i18n.ts';

function nk4(ko: string, ja: string, en: string, zhTw: string): string {
  const l = getSavedLang();
  return l === 'ja' ? ja : l === 'en' ? en : l === 'zh-tw' ? zhTw : ko;
}

export type NanikiruViewMode = 'quiz' | 'answer' | 'both';
export type NanikiruBarScope = 'current' | 'all' | 'custom';
export type NanikiruSummaryStyle = 'matrix' | 'rows';

export interface NanikiruRiverTile {
  tile: string;
  tsumogiri?: boolean;
  riichi?: boolean;
  called?: boolean;
}

export interface NanikiruMeld {
  type?: string;
  tiles?: string[];
  consumed?: string[];
  called?: string;
  added?: string;
  sidePos?: 'left' | 'mid' | 'right';
}

export interface NanikiruModelRec {
  id: string;
  label: string;
  shortLabel?: string;
  color: string;
  bestAction: string;
  bestProb: number | null;
  actualAction: string;
  actualProb: number | null;
  tileProbs?: Record<string, number>;
  riichiProbs?: Record<string, number>;
  candidates: Array<{ action: string; prob: number | null; ev?: number | null }>;
}

export interface NanikiruSnapshot {
  mode: '4p' | '3p';
  roundType: 1 | 2 | 3; // 1=single, 2=east, 3=hanchan
  roundTitle: string;
  turn: number | null;
  remaining: number | null;
  honba: number;
  kyotaku: number;
  doraMarkers: string[];
  seat: number;
  oya: number;
  seatNames: string[];
  seatWinds: string[];
  scores: number[];
  riichi: boolean[];
  rivers: NanikiruRiverTile[][];
  melds: NanikiruMeld[][];
  kitas: number[];
  handTiles: string[];
  drawnTile: string | null;
  triggerPai?: string;
  actualAction: string;
  bestAction: string;
  primaryModel: NanikiruModelRec | null;
  allModels: NanikiruModelRec[];
  /** Per-tile probability map for primary model (tile code -> 0..1) */
  tileProbs: Record<string, number>;
  /** Optional last discard marker { seat, index } */
  lastDiscard?: { seat: number; idx: number } | null;
}

export interface NanikiruRenderOptions {
  barScope: NanikiruBarScope;
  selectedModelIds: string[];
  hideNicknames: boolean;
  summaryStyle: NanikiruSummaryStyle;
}

const FONT_STACK = 'Pretendard, "Noto Sans KR", -apple-system, BlinkMacSystemFont, sans-serif';

export function getNanikiruWatermarkText(): string {
  if (typeof window !== 'undefined' && window.location?.host) {
    const host = window.location.host.toLowerCase();
    const isLocalOrNative =
      host.startsWith('localhost') ||
      host.startsWith('127.0.0.1') ||
      host.endsWith('.localhost') ||
      host === 'appassets.androidplatform.net' ||
      /^\d+\.\d+\.\d+\.\d+(?::\d+)?$/.test(host);
    if (!isLocalOrNative) {
      return `paipu-review · ${window.location.host}`;
    }
  }
  const envSite = String(import.meta.env.VITE_PUBLIC_SITE_URL || '').trim();
  if (envSite) {
    const clean = envSite.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (clean) return `paipu-review · ${clean}`;
  }
  return 'paipu-review · paipu-review.cnabe.stream';
}

const tileImgCache = new Map<string, Promise<HTMLImageElement | null>>();
let bundleJsonPromise: Promise<Record<string, string> | null> | null = null;

function normTileCode(tc: string): string {
  const s = String(tc || '').trim();
  if (s === '5mr' || s === 'r5m') return '0m';
  if (s === '5pr' || s === 'r5p') return '0p';
  if (s === '5sr' || s === 'r5s') return '0s';
  if (s === '1z') return 'E';
  if (s === '2z') return 'S';
  if (s === '3z') return 'W';
  if (s === '4z') return 'N';
  if (s === '5z') return 'P';
  if (s === '6z') return 'F';
  if (s === '7z') return 'C';
  return s;
}

function getTileBundle(): Promise<Record<string, string> | null> {
  if (!bundleJsonPromise) {
    bundleJsonPromise = fetch('/portal/tiles/bundle.json', { cache: 'force-cache' })
      .then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : null))
      .catch(() => null);
  }
  return bundleJsonPromise;
}

function loadImageFromSvgText(svgText: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    try {
      // Ensure xmlns exists for standalone SVG decoding in <img>
      const fixed = svgText.includes('xmlns=')
        ? svgText
        : svgText.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
      const blob = new Blob([fixed], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

function loadImageFromUrl(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function loadTileImg(tc: string): Promise<HTMLImageElement | null> {
  const code = normTileCode(tc);
  if (!code) return Promise.resolve(null);
  const hit = tileImgCache.get(code);
  if (hit) return hit;

  const p = (async (): Promise<HTMLImageElement | null> => {
    // 1. Prefer the exact prebundled tile SVG text used by the viewer
    const bundle = await getTileBundle();
    if (bundle && typeof bundle[code] === 'string' && bundle[code]) {
      const img = await loadImageFromSvgText(bundle[code]);
      if (img) return img;
    }
    // 2. Try direct static SVG asset
    const direct = await loadImageFromUrl(`/portal/tiles/${encodeURIComponent(code)}.svg`);
    if (direct) return direct;
    // 3. Guaranteed procedural inline SVG fallback from tiles.js
    const hp = (window as unknown as { HoloPortal?: { tiles?: { buildTileSvg?: (c: string) => string } } }).HoloPortal;
    if (hp?.tiles?.buildTileSvg) {
      const svgStr = hp.tiles.buildTileSvg(code);
      if (svgStr) {
        const img = await loadImageFromSvgText(svgStr);
        if (img) return img;
      }
    }
    return null;
  })();

  tileImgCache.set(code, p);
  return p;
}

function roundTypeText(rt: 1 | 2 | 3): { label: string; bg: string; border: string; fg: string } {
  if (rt === 1) return { label: nk4('일국전', '一局戦', 'Single', '一局戰'), bg: '#fffdf9', border: '#b9ae9a', fg: '#1c1610' };
  if (rt === 2) return { label: nk4('동풍전', '東風戦', 'East', '東風戰'), bg: '#fffdf9', border: '#b9ae9a', fg: '#1c1610' };
  return { label: nk4('반장전', '半荘戦', 'South', '半莊戰'), bg: '#fffdf9', border: '#b9ae9a', fg: '#1c1610' };
}

function extractActionTiles(act: string): string[] {
  const raw = String(act || '').trim();
  if (!raw) return [];
  const body = raw.includes(':') ? raw.split(':', 2)[1] || '' : raw;
  const matches = body.match(/(?:5[mps]r|r5[mps]|0[mps]|[1-9][mps]|[1-7]z|[ESWNPFC])/g);
  if (!matches) return [];
  return matches.map(normTileCode).filter(isTileCode);
}

function parseActionDisplay(act: string): { verb: string; verbColor: string; tiles: string[] } {
  const raw = String(act || '').trim();
  const low = raw.toLowerCase();
  if (low === 'skip' || low === 'pass' || low === 'none') {
    return { verb: nk4('패스', 'スルー', 'Pass', '跳過'), verbColor: '#475569', tiles: [] };
  }
  if (low === 'riichi' || low === 'reach') {
    return { verb: nk4('리치', 'リーチ', 'Riichi', '立直'), verbColor: '#dc2626', tiles: [] };
  }
  if (low === 'tsumo') {
    return { verb: nk4('쯔모', 'ツモ', 'Tsumo', '自摸'), verbColor: '#991b1b', tiles: [] };
  }
  if (low === 'ron') {
    return { verb: nk4('론', 'ロン', 'Ron', '榮和'), verbColor: '#991b1b', tiles: [] };
  }
  if (low === 'kita' || low === 'nukidora' || low === 'nukidora:n') {
    return { verb: nk4('북빼기', '北抜き', 'Kita', '拔北'), verbColor: '#0f766e', tiles: ['N'] };
  }
  if (low === 'kyushu') {
    return { verb: nk4('구종구패', '九種九牌', 'Nine Term.', '九種九牌'), verbColor: '#475569', tiles: [] };
  }
  if (raw.includes(':')) {
    const [prefix] = raw.split(':', 2);
    const pl = prefix.toLowerCase();
    const tiles = extractActionTiles(raw);
    if (pl === 'chi') return { verb: nk4('치', 'チー', 'Chi', '吃'), verbColor: '#15803d', tiles };
    if (pl === 'pon') return { verb: nk4('퐁', 'ポン', 'Pon', '碰'), verbColor: '#1d4ed8', tiles };
    if (pl === 'ankan') return { verb: nk4('안깡', '暗槓', 'Ankan', '暗槓'), verbColor: '#7e22ce', tiles };
    if (pl === 'kakan') return { verb: nk4('가깡', '加槓', 'Kakan', '加槓'), verbColor: '#7e22ce', tiles };
    if (pl === 'daiminkan' || pl === 'kan') return { verb: nk4('깡', 'カン', 'Kan', '槓'), verbColor: '#7e22ce', tiles };
    if (pl === 'riichi' || pl === 'reach') return { verb: nk4('리치', 'リーチ', 'Riichi', '立直'), verbColor: '#dc2626', tiles };
    return { verb: prefix, verbColor: '#334155', tiles };
  }
  const tiles = extractActionTiles(raw);
  return { verb: '', verbColor: '#1e293b', tiles };
}

function formatActionKorean(act: string): string {
  const raw = String(act || '').trim();
  if (!raw) return '-';
  const lang = getSavedLang();
  const tileLoc = (t: string): string => {
    const n = normTileCode(t);
    if (lang === 'en') {
      const honorEn: Record<string, string> = { E: 'East', S: 'South', W: 'West', N: 'North', P: 'White', F: 'Green', C: 'Red' };
      if (honorEn[n]) return honorEn[n];
      const m = /^([0-9])([mps])$/.exec(n);
      if (!m) return n;
      return m[1] === '0' ? `Red 5${m[2]}` : `${m[1]}${m[2]}`;
    }
    if (lang === 'ja') {
      const honorJa: Record<string, string> = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中' };
      if (honorJa[n]) return honorJa[n];
      const m = /^([0-9])([mps])$/.exec(n);
      if (!m) return n;
      return m[1] === '0' ? `赤5${m[2]}` : `${m[1]}${m[2]}`;
    }
    if (lang === 'zh-tw') {
      const honorTw: Record<string, string> = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中' };
      if (honorTw[n]) return honorTw[n];
      const m = /^([0-9])([mps])$/.exec(n);
      if (!m) return n;
      const suit = m[2] === 'm' ? '萬' : m[2] === 'p' ? '筒' : '索';
      return m[1] === '0' ? `赤5${suit}` : `${m[1]}${suit}`;
    }
    const honor: Record<string, string> = {
      E: '동',
      S: '남',
      W: '서',
      N: '북',
      P: '백',
      F: '발',
      C: '중',
    };
    if (honor[n]) return honor[n];
    const m = /^([0-9])([mps])$/.exec(n);
    if (!m) return n;
    const suit = m[2] === 'm' ? '만' : m[2] === 'p' ? '통' : '삭';
    return m[1] === '0' ? `적5${suit}` : `${m[1]}${suit}`;
  };
  const { verb, tiles } = parseActionDisplay(raw);
  const tilesTxt = tiles.map(tileLoc).join('');
  if (verb && tilesTxt) return `${verb} ${tilesTxt}`;
  if (verb) return verb;
  return tilesTxt || raw;
}

function actionBaseTile(act: string): string {
  const raw = String(act || '').trim();
  if (!raw) return '';
  if (raw.includes(':')) {
    const rest = raw.split(':', 2)[1] || '';
    return normTileCode(rest.split(/[,\s/]+/)[0] || '');
  }
  return normTileCode(raw);
}

function isTileCode(code: string): boolean {
  return /^[0-9][mps]$|^[ESWNPFC]$/.test(code);
}

function deriveModelProbs(m: NanikiruModelRec): {
  tileProbs: Record<string, number>;
  riichiProbs: Record<string, number>;
} {
  if (m.tileProbs && Object.keys(m.tileProbs).length > 0) {
    return {
      tileProbs: m.tileProbs,
      riichiProbs: m.riichiProbs || {},
    };
  }
  const tp: Record<string, number> = {};
  const rp: Record<string, number> = {};
  for (const c of m.candidates || []) {
    if (!c?.action || c.prob == null || !Number.isFinite(c.prob) || c.prob <= 0) continue;
    const bt = actionBaseTile(c.action);
    if (!bt) continue;
    if (/^(riichi|reach):/i.test(c.action)) {
      rp[bt] = Math.max(rp[bt] || 0, c.prob);
    } else {
      tp[bt] = Math.max(tp[bt] || 0, c.prob);
    }
  }
  return { tileProbs: tp, riichiProbs: rp };
}

function resolveModelsForRender(
  snap: NanikiruSnapshot,
  opts: NanikiruRenderOptions,
): NanikiruModelRec[] {
  const all = snap.allModels.length > 0 ? snap.allModels : snap.primaryModel ? [snap.primaryModel] : [];
  if (all.length === 0) return [];
  if (opts.barScope === 'current') {
    return snap.primaryModel ? [snap.primaryModel] : [all[0]];
  }
  if (opts.barScope === 'custom') {
    const selSet = new Set(opts.selectedModelIds.map((x) => x.toLowerCase()));
    const picked = all.filter((m) => selSet.has(m.id.toLowerCase()));
    return picked.length > 0 ? picked : [all[0]];
  }
  return all;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawTileFace(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: { dim?: boolean; rotate?: number; highlight?: string; back?: boolean; fallbackCode?: string },
): void {
  ctx.save();
  if (opts?.rotate) {
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate(opts.rotate);
    ctx.translate(-w / 2, -h / 2);
    x = 0;
    y = 0;
  }

  const rad = Math.max(2.5, w * 0.13);
  if (opts?.back) {
    drawRoundedRect(ctx, x, y, w, h, rad);
    ctx.fillStyle = '#316b55';
    ctx.fill();
    ctx.strokeStyle = '#1f4a3a';
    ctx.lineWidth = 1;
    ctx.stroke();
    drawRoundedRect(ctx, x + 2, y + 2, Math.max(2, w - 4), Math.max(2, h - 4), Math.max(1.5, rad - 1));
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Subtle tile drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(24, 18, 10, 0.14)';
  ctx.shadowBlur = 2.5;
  ctx.shadowOffsetY = 1;
  drawRoundedRect(ctx, x, y, w, h, rad);
  ctx.fillStyle = '#fffdf9';
  ctx.fill();
  ctx.restore();

  if (img) {
    ctx.save();
    drawRoundedRect(ctx, x, y, w, h, rad);
    ctx.clip();
    ctx.drawImage(img, x, y, w, h);
    ctx.restore();
  } else {
    // Text fallback only if image decoding somehow failed
    drawRoundedRect(ctx, x, y, w, h, rad);
    ctx.fillStyle = '#fffdf9';
    ctx.fill();
    ctx.strokeStyle = '#b9ae9a';
    ctx.lineWidth = 1;
    ctx.stroke();
    if (opts?.fallbackCode) {
      ctx.font = `800 ${Math.max(10, Math.round(w * 0.42))}px ${FONT_STACK}`;
      ctx.fillStyle = '#1f1912';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatActionKorean(opts.fallbackCode), x + w / 2, y + h / 2);
      ctx.textBaseline = 'alphabetic';
    }
  }

  if (opts?.dim) {
    drawRoundedRect(ctx, x, y, w, h, rad);
    ctx.fillStyle = 'rgba(38, 30, 20, 0.23)';
    ctx.fill();
  }

  if (opts?.highlight) {
    drawRoundedRect(ctx, x - 0.5, y - 0.5, w + 1, h + 1, rad + 0.5);
    ctx.strokeStyle = opts.highlight;
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }

  ctx.restore();
}

export interface MeldVisualPiece {
  kind: 'upright' | 'side' | 'kakan-stack' | 'back';
  tile?: string;
  addedTile?: string;
}

/**
 * Converts a tabletop meld (chi / pon / daiminkan / kakan / ankan) into ordered visual pieces,
 * matching standard Riichi Mahjong & viewer.js `renderMeldsHtml` orientation:
 *  - `chi`: called tile lies sideways on the left (e.g. 546 -> [5 sideways][4][6])
 *  - `pon` / `daiminkan`: called tile lies sideways at `sidePos` (`left` | `mid` | `right`)
 *  - `kakan` (소명깡): `added` tile stacks sideways directly on top of sideways `called` tile
 *  - `ankan` (안깡): `[back][t][t][back]`
 */
export function buildMeldVisualPieces(m: NanikiruMeld): MeldVisualPiece[] {
  const mtype = String(m.type || '').toLowerCase();
  const rawConsumed = Array.isArray(m.consumed) && m.consumed.length > 0 ? m.consumed : [];
  const rawTiles = Array.isArray(m.tiles) && m.tiles.length > 0 ? m.tiles : [];
  const called = m.called ? normTileCode(m.called) : '';
  const added = m.added ? normTileCode(m.added) : '';

  if (mtype === 'ankan') {
    const src = rawConsumed.length > 0 ? rawConsumed : rawTiles;
    const t1 = normTileCode(src[1] || src[0] || '');
    const t2 = normTileCode(src[2] || src[0] || t1);
    return [
      { kind: 'back' },
      { kind: 'upright', tile: t1 },
      { kind: 'upright', tile: t2 },
      { kind: 'back' },
    ];
  }

  // Determine upright consumed tiles
  let upList: string[] = [];
  if (rawConsumed.length > 0) {
    upList = rawConsumed.map(normTileCode).filter(Boolean);
  } else if (rawTiles.length > 0) {
    // Strip one copy of `called` (and `added` for kakan) if only `tiles` was supplied
    const copy = rawTiles.map(normTileCode).filter(Boolean);
    if (called) {
      const idx = copy.indexOf(called);
      if (idx >= 0) copy.splice(idx, 1);
    }
    if (mtype === 'kakan' && added) {
      const idx = copy.indexOf(added);
      if (idx >= 0) copy.splice(idx, 1);
    }
    upList = copy;
  }

  const upPieces: MeldVisualPiece[] = upList.map((t) => ({ kind: 'upright', tile: t }));
  let sidePiece: MeldVisualPiece | null = null;
  if (mtype === 'kakan' && called) {
    sidePiece = { kind: 'kakan-stack', tile: called, addedTile: added || called };
  } else if (called) {
    sidePiece = { kind: 'side', tile: called };
  } else if (mtype === 'kakan' && upPieces.length >= 3) {
    // Fallback when only 4 tiles exist without explicit called/added
    const t = upPieces.pop()!.tile || '';
    const t2 = upPieces.pop()!.tile || t;
    sidePiece = { kind: 'kakan-stack', tile: t2, addedTile: t };
  }

  if (!sidePiece) return upPieces;
  if (m.sidePos === 'right') return [...upPieces, sidePiece];
  if (m.sidePos === 'mid') {
    return upPieces.length >= 2
      ? [upPieces[0], sidePiece, ...upPieces.slice(1)]
      : [sidePiece, ...upPieces];
  }
  return [sidePiece, ...upPieces];
}

/**
 * Converts a call/kan action string (e.g. `chi:4p6p` with trigger `5p`, `pon:5pr5p`,
 * `kakan:8m`, `ankan:7s`, `daiminkan:5p`) into visual meld pieces for result rows.
 */
export function buildActionMeldPieces(act: string, triggerPai?: string): MeldVisualPiece[] | null {
  const raw = String(act || '').trim();
  if (!raw.includes(':')) return null;
  const [prefix] = raw.split(':', 2);
  const pl = prefix.toLowerCase();
  const tiles = extractActionTiles(raw);
  const trig = triggerPai ? normTileCode(triggerPai) : '';

  if (pl === 'chi' && tiles.length >= 2) {
    if (trig && isTileCode(trig)) {
      return [
        { kind: 'side', tile: trig },
        { kind: 'upright', tile: tiles[0] },
        { kind: 'upright', tile: tiles[1] },
      ];
    }
    return tiles.slice(0, 3).map((t) => ({ kind: 'upright', tile: t }));
  }
  if (pl === 'pon' && tiles.length >= 1) {
    const up = tiles.length >= 2 ? tiles.slice(0, 2) : [tiles[0], tiles[0]];
    if (trig && isTileCode(trig)) {
      return [
        { kind: 'side', tile: trig },
        { kind: 'upright', tile: up[0] },
        { kind: 'upright', tile: up[1] },
      ];
    }
    return up.map((t) => ({ kind: 'upright', tile: t }));
  }
  if (pl === 'kakan' && tiles.length >= 1) {
    const t = tiles[0];
    return [
      { kind: 'kakan-stack', tile: t, addedTile: t },
      { kind: 'upright', tile: t },
      { kind: 'upright', tile: t },
    ];
  }
  if (pl === 'ankan' && tiles.length >= 1) {
    const t = tiles[0];
    return [
      { kind: 'back' },
      { kind: 'upright', tile: t },
      { kind: 'upright', tile: t },
      { kind: 'back' },
    ];
  }
  if ((pl === 'daiminkan' || pl === 'kan') && tiles.length >= 1) {
    const base = tiles[0];
    const side = trig && isTileCode(trig) ? trig : base;
    const up = tiles.length >= 3 ? tiles.slice(0, 3) : [base, base, base];
    return [
      { kind: 'side', tile: side },
      ...up.map((t) => ({ kind: 'upright' as const, tile: t })),
    ];
  }
  return null;
}

export function measureMeldPiecesWidth(pieces: MeldVisualPiece[], tw: number, th: number, gap = 1.5): number {
  if (!pieces.length) return 0;
  let w = 0;
  pieces.forEach((p, idx) => {
    if (idx > 0) w += gap;
    w += p.kind === 'side' || p.kind === 'kakan-stack' ? th : tw;
  });
  return w;
}

function drawMeldPieces(
  ctx: CanvasRenderingContext2D,
  pieces: MeldVisualPiece[],
  imgMap: Map<string, HTMLImageElement | null>,
  startX: number,
  bottomY: number,
  tw: number,
  th: number,
  gap = 1.5,
): number {
  let x = startX;
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (i > 0) x += gap;
    if (p.kind === 'back') {
      drawTileFace(ctx, null, x, bottomY - th, tw, th, { back: true });
      x += tw;
    } else if (p.kind === 'upright') {
      const code = normTileCode(p.tile || '');
      drawTileFace(ctx, imgMap.get(code) ?? null, x, bottomY - th, tw, th, { fallbackCode: code });
      x += tw;
    } else if (p.kind === 'side') {
      const code = normTileCode(p.tile || '');
      // Visually spans width=th, height=tw flush at bottomY
      const centerX = x + th / 2;
      const centerY = bottomY - tw / 2;
      drawTileFace(ctx, imgMap.get(code) ?? null, centerX - tw / 2, centerY - th / 2, tw, th, {
        rotate: -Math.PI / 2,
        fallbackCode: code,
      });
      x += th;
    } else if (p.kind === 'kakan-stack') {
      const baseCode = normTileCode(p.tile || '');
      const addCode = normTileCode(p.addedTile || p.tile || '');
      const centerX = x + th / 2;
      // Bottom sideways called tile
      const botCenterY = bottomY - tw / 2;
      drawTileFace(ctx, imgMap.get(baseCode) ?? null, centerX - tw / 2, botCenterY - th / 2, tw, th, {
        rotate: -Math.PI / 2,
        fallbackCode: baseCode,
      });
      // Top stacked sideways added tile (Shouminkan / 소명깡)
      const topCenterY = bottomY - tw - 1 - tw / 2;
      drawTileFace(ctx, imgMap.get(addCode) ?? null, centerX - tw / 2, topCenterY - th / 2, tw, th, {
        rotate: -Math.PI / 2,
        fallbackCode: addCode,
      });
      x += th;
    }
  }
  return x - startX;
}

function collectNeededTileCodes(snap: NanikiruSnapshot): string[] {
  const set = new Set<string>(['N']);
  for (const t of snap.doraMarkers) set.add(normTileCode(t));
  for (const t of snap.handTiles) set.add(normTileCode(t));
  if (snap.drawnTile) set.add(normTileCode(snap.drawnTile));
  if (snap.triggerPai) set.add(normTileCode(snap.triggerPai));
  for (const r of snap.rivers) {
    for (const item of r) set.add(normTileCode(item.tile));
  }
  for (const ms of snap.melds) {
    for (const m of ms) {
      for (const t of m.tiles || []) set.add(normTileCode(t));
      for (const t of m.consumed || []) set.add(normTileCode(t));
      if (m.called) set.add(normTileCode(m.called));
      if (m.added) set.add(normTileCode(m.added));
    }
  }
  for (const m of snap.allModels) {
    for (const c of m.candidates.slice(0, 6)) {
      for (const tc of extractActionTiles(c.action)) set.add(tc);
    }
  }
  for (const tc of extractActionTiles(snap.actualAction)) set.add(tc);
  for (const tc of extractActionTiles(snap.bestAction)) set.add(tc);
  return Array.from(set).filter((c) => isTileCode(c));
}

function drawHandSection(
  ctx: CanvasRenderingContext2D,
  snap: NanikiruSnapshot,
  imgMap: Map<string, HTMLImageElement | null>,
  x: number,
  y: number,
  w: number,
  showAiBars: boolean,
  activeModels: NanikiruModelRec[],
  hideNicknames: boolean,
): number {
  const selfMelds = snap.melds[snap.seat] || [];
  const hasMultiLegend = showAiBars && activeModels.length > 1;
  const legendH = hasMultiLegend ? 24 : 0;
  const barAreaH = showAiBars ? 80 : 10;
  const tileW = 58;
  const tileH = 78;
  const gap = 3;
  const drawnGap = 15;
  const meldTileW = 34;
  const meldTileH = 46;
  const selfMeldPieces = selfMelds.map((m) => buildMeldVisualPieces(m));
  const selfMeldW =
    selfMeldPieces.length > 0
      ? selfMeldPieces.reduce((acc, ps) => acc + measureMeldPiecesWidth(ps, meldTileW, meldTileH, 1.5) + 8, 12)
      : 0;
  const outerNickH = !hideNicknames ? 26 : 0;
  const bottomPad = showAiBars ? 26 : 12;
  const secH = legendH + barAreaH + tileH + bottomPad + outerNickH;

  drawRoundedRect(ctx, x, y, w, secH, 12);
  ctx.fillStyle = '#f8f4ea';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Model legend strip (matching viewer's colored model dots)
  if (hasMultiLegend) {
    let lx = x + 14;
    const ly = y + 17;
    ctx.font = `700 11px ${FONT_STACK}`;
    ctx.fillStyle = '#6b5e4c';
    ctx.textAlign = 'left';
    const recLbl = nk4('추천도:', '推奨:', 'Prob:', '推薦:');
    ctx.fillText(recLbl, lx, ly);
    lx += ctx.measureText(recLbl).width + 8;
    for (const m of activeModels) {
      ctx.fillStyle = m.color || '#22c55e';
      drawRoundedRect(ctx, lx, ly - 8.5, 9, 9, 2.5);
      ctx.fill();
      ctx.font = `700 11px ${FONT_STACK}`;
      ctx.fillStyle = '#29221a';
      ctx.fillText(m.label, lx + 13, ly);
      lx += ctx.measureText(m.label).width + 24;
      if (lx > x + w - 90) break;
    }
  } else if (showAiBars && activeModels.length === 1) {
    const m = activeModels[0];
    ctx.fillStyle = m.color || '#22c55e';
    drawRoundedRect(ctx, x + 14, y + 10, 9, 9, 2.5);
    ctx.fill();
    ctx.font = `700 11.5px ${FONT_STACK}`;
    ctx.fillStyle = '#3d3428';
    ctx.textAlign = 'left';
    ctx.fillText(m.label, x + 28, y + 18.5);
  }

  const items: Array<{ tile: string; isDrawn: boolean }> = snap.handTiles.map((t) => ({
    tile: t,
    isDrawn: false,
  }));
  if (snap.drawnTile) items.push({ tile: snap.drawnTile, isDrawn: true });

  const handTotalW =
    items.length * tileW +
    Math.max(0, items.length - 1) * gap +
    (snap.drawnTile ? drawnGap : 0);
  const fullContentW = handTotalW + selfMeldW;
  const scaleDown = fullContentW > w - 24 ? (w - 24) / fullContentW : 1;
  const effTileW = Math.floor(tileW * scaleDown);
  const effTileH = Math.floor(tileH * scaleDown);
  const effGap = Math.max(2, Math.floor(gap * scaleDown));
  const effDrawnGap = Math.floor(drawnGap * scaleDown);

  const scaledHandW =
    items.length * effTileW +
    Math.max(0, items.length - 1) * effGap +
    (snap.drawnTile ? effDrawnGap : 0);
  const scaledTotalW = scaledHandW + selfMeldW;
  let curX = x + Math.max(12, (w - scaledTotalW) / 2);
  const tileY = y + legendH + barAreaH + 6;

  // Prepare per-model probability maps for the viewer-style `.rv-rec-bars`
  const modelMaps = activeModels.map((m) => ({
    model: m,
    ...deriveModelProbs(m),
    bestTile: actionBaseTile(m.bestAction),
  }));
  const primaryEntry = modelMaps[0] || null;
  const primaryBestTile = primaryEntry?.bestTile || actionBaseTile(snap.bestAction);
  const actTile = actionBaseTile(snap.actualAction);
  const seenBarTiles = new Set<string>();
  const seenActTile = { marked: false };

  for (const it of items) {
    if (it.isDrawn) curX += effDrawnGap;
    const code = normTileCode(it.tile);
    const shouldDrawBarsForTile = showAiBars && !seenBarTiles.has(code);

    if (shouldDrawBarsForTile && modelMaps.length > 0) {
      // Collect visible bars for this tile (just like viewer.js `.rv-rec-bars`)
      const bars: Array<{ prob: number; color: string; isRiichi: boolean; isPrimary: boolean }> = [];
      modelMaps.forEach((mm, idx) => {
        const pNorm = mm.tileProbs[code] ?? 0;
        const pRiichi = mm.riichiProbs[code] ?? 0;
        if (pNorm >= 0.005) {
          bars.push({
            prob: pNorm,
            color: mm.model.color || '#22c55e',
            isRiichi: false,
            isPrimary: idx === 0,
          });
        }
        if (pRiichi >= 0.005) {
          bars.push({
            prob: pRiichi,
            color: '#f43f5e',
            isRiichi: true,
            isPrimary: idx === 0,
          });
        }
      });

      if (bars.length > 0) {
        seenBarTiles.add(code);
        const maxBarH = 48;
        const nBars = bars.length;
        const barW =
          nBars === 1
            ? Math.min(20, Math.round(effTileW * 0.44))
            : nBars === 2
              ? Math.min(14, Math.round(effTileW * 0.31))
              : nBars === 3
                ? 10
                : nBars === 4
                  ? 8
                  : Math.max(5, Math.floor((effTileW - 4 - (nBars - 1) * 2) / nBars));
        const barGap = nBars >= 5 ? 1.5 : 2.5;
        const totalBarsW = nBars * barW + (nBars - 1) * barGap;
        let bx = curX + (effTileW - totalBarsW) / 2;

        // Draw bars + percentage labels matching viewer `.rv-rec-bars`
        let topBarY = tileY - 5;
        let topProb = 0;
        let topColor = '#334155';
        let topIsRiichi = false;

        for (const b of bars) {
          const bh = Math.max(5, Math.round(maxBarH * Math.min(1, b.prob)));
          const by = tileY - 5 - bh;
          drawRoundedRect(ctx, bx, by, barW, bh, Math.min(3, barW / 2));
          ctx.fillStyle = b.color;
          ctx.fill();

          if (b.isRiichi) {
            // Subtle crimson top cap highlight for riichi bar
            drawRoundedRect(ctx, bx, by, barW, Math.min(4, bh), 2);
            ctx.fillStyle = '#e11d48';
            ctx.fill();
          }

          if (b.isPrimary || b.prob > topProb) {
            if (b.isPrimary && !topIsRiichi) {
              topProb = b.prob;
              topBarY = Math.min(topBarY, by);
              topColor = b.color;
              topIsRiichi = b.isRiichi;
            } else if (!bars.some((x) => x.isPrimary) && b.prob >= topProb) {
              topProb = b.prob;
              topBarY = Math.min(topBarY, by);
              topColor = b.color;
              topIsRiichi = b.isRiichi;
            }
          }
          if (by < topBarY) topBarY = by;

          // Single-model pair (normal + riichi): show % above each bar
          if (modelMaps.length === 1 && nBars === 2) {
            const pct = Math.round(b.prob * 100);
            ctx.font = `800 9.5px ${FONT_STACK}`;
            ctx.fillStyle = b.isRiichi ? '#e11d48' : '#1e293b';
            ctx.textAlign = 'center';
            ctx.fillText(b.isRiichi ? nk4(`리${pct}%`, `立${pct}%`, `R${pct}%`, `立${pct}%`) : `${pct}%`, bx + barW / 2, by - 3);
          }

          bx += barW + barGap;
        }

        // Percentage label above bars (single bar or multi-model top/primary bar)
        if (!(modelMaps.length === 1 && nBars === 2)) {
          const dispBar = bars.find((b) => b.isPrimary) || bars.reduce((a, b) => (b.prob > a.prob ? b : a));
          const pct = Math.round(dispBar.prob * 100);
          ctx.font = `800 ${pct >= 10 || code === primaryBestTile ? 11 : 10}px ${FONT_STACK}`;
          ctx.fillStyle = dispBar.isRiichi ? '#e11d48' : code === primaryBestTile ? topColor : '#334155';
          ctx.textAlign = 'center';
          const lbl = dispBar.isRiichi ? nk4(`리치 ${pct}%`, `立直 ${pct}%`, `R ${pct}%`, `立直 ${pct}%`) : `${pct}%`;
          ctx.fillText(lbl, curX + effTileW / 2, topBarY - 4);
        }
      }
    }

    let hiColor: string | undefined;
    const isThisBest = showAiBars && code === primaryBestTile;
    const isThisAct = showAiBars && code === actTile && !seenActTile.marked;
    if (isThisAct) seenActTile.marked = true;
    if (isThisBest && isThisAct) hiColor = '#16a34a';
    else if (isThisBest) hiColor = primaryEntry?.model.color || '#16a34a';
    else if (isThisAct) hiColor = '#dc2626';

    drawTileFace(ctx, imgMap.get(code) ?? null, curX, tileY, effTileW, effTileH, {
      highlight: hiColor,
      fallbackCode: code,
    });

    if (isThisAct) {
      const badgeTxt = isThisBest ? nk4('일치', '一致', 'Match', '一致') : nk4('실제', '実戦', 'Play', '實戰');
      const bw = Math.max(32, ctx.measureText(badgeTxt).width + 10);
      drawRoundedRect(ctx, curX + (effTileW - bw) / 2, tileY + effTileH + 4, bw, 15, 4);
      ctx.fillStyle = isThisBest ? '#dcfce7' : '#fee2e2';
      ctx.fill();
      ctx.strokeStyle = isThisBest ? '#16a34a' : '#dc2626';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.font = `800 9.5px ${FONT_STACK}`;
      ctx.fillStyle = isThisBest ? '#15803d' : '#b91c1c';
      ctx.textAlign = 'center';
      ctx.fillText(badgeTxt, curX + effTileW / 2, tileY + effTileH + 14.5);
    }

    curX += effTileW + effGap;
  }

  // Self melds right beside hand (with sideways called tiles & stacked Shouminkan / 소명깡!)
  if (selfMeldPieces.length > 0) {
    let mx = curX + 10;
    const meldBottomY = tileY + effTileH;
    const effMeldW = Math.max(22, Math.floor(meldTileW * scaleDown));
    const effMeldH = Math.max(30, Math.floor(meldTileH * scaleDown));
    for (const pieces of selfMeldPieces) {
      mx += drawMeldPieces(ctx, pieces, imgMap, mx, meldBottomY, effMeldW, effMeldH, 1.5) + 8;
    }
  }

  // Player nameplate badge OUTSIDE (below) the player's hand — matching the viewer & opponent layout
  if (!hideNicknames) {
    const rawName = snap.seatNames[snap.seat] || `P${snap.seat + 1}`;
    const kitaCnt = snap.kitas[snap.seat] || 0;
    const kitaWord = nk4('북', '北', 'Kita', '北');
    const labelStr = `★ ${rawName}${kitaCnt > 0 ? ` · ${kitaWord}×${kitaCnt}` : ''}`;
    ctx.font = `700 12px ${FONT_STACK}`;
    const nw = Math.min(240, ctx.measureText(labelStr).width + 20);
    const pillCx = x + w / 2;
    const pillCy = y + secH - 14;
    drawRoundedRect(ctx, pillCx - nw / 2, pillCy - 10, nw, 20, 10);
    ctx.fillStyle = '#e0e7ff';
    ctx.fill();
    ctx.strokeStyle = '#6366f1';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#3730a3';
    ctx.textAlign = 'center';
    ctx.fillText(labelStr, pillCx, pillCy + 4);
  }

  return secH;
}

function drawModelsSummarySection(
  ctx: CanvasRenderingContext2D,
  snap: NanikiruSnapshot,
  imgMap: Map<string, HTMLImageElement | null>,
  x: number,
  y: number,
  w: number,
  activeModels: NanikiruModelRec[],
): number {
  const rowH = 40;
  const headerH = 34;
  const padY = 10;
  const totalH = headerH + Math.max(1, activeModels.length) * rowH + padY;

  drawRoundedRect(ctx, x, y, w, totalH, 12);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  ctx.font = `800 13.5px ${FONT_STACK}`;
  ctx.fillStyle = '#1e293b';
  ctx.textAlign = 'left';
  ctx.fillText(nk4('AI 추천 타패', 'AI 推奨打牌', 'AI Recommended Moves', 'AI 推薦捨牌'), x + 16, y + 23);

  if (snap.actualAction) {
    ctx.font = `700 12px ${FONT_STACK}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.fillText(`${nk4('실제 선택', '実戦打牌', 'Played', '實戰選擇')}: ${formatActionKorean(snap.actualAction)}`, x + w - 16, y + 23);
  }

  if (activeModels.length === 0) {
    ctx.font = `600 13px ${FONT_STACK}`;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'left';
    ctx.fillText(nk4('이 국면에 AI 판단 데이터가 없습니다.', 'この局面のAI判断データがありません。', 'No AI evaluation data for this turn.', '此局面無 AI 判斷資料。'), x + 16, y + headerH + 22);
    return totalH;
  }

  activeModels.forEach((m, idx) => {
    const ry = y + headerH + idx * rowH;
    if (idx > 0) {
      ctx.strokeStyle = '#ebe5d8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 14, ry);
      ctx.lineTo(x + w - 14, ry);
      ctx.stroke();
    }

    // Colored model bar + label (matching viewer `.rv-model-btn` / engine comparison row)
    drawRoundedRect(ctx, x + 15, ry + 11, 5, rowH - 22, 2.5);
    ctx.fillStyle = m.color || '#22c55e';
    ctx.fill();

    ctx.font = `800 12.5px ${FONT_STACK}`;
    ctx.fillStyle = '#0f172a';
    ctx.textAlign = 'left';
    ctx.fillText(m.label, x + 27, ry + rowH / 2 + 4.5);

    // Top 3 candidates with real mini tile SVG + colored probability fill bar
    const cands = m.candidates.slice(0, 3);
    const colStart = x + 178;
    const availW = w - 192;
    const slotW = Math.floor((availW - 16) / 3);

    cands.forEach((c, ci) => {
      const cx = colStart + ci * (slotW + 8);
      const pillY = ry + 5;
      const pillH = rowH - 10;
      const prob = c.prob != null && Number.isFinite(c.prob) ? Math.max(0, Math.min(1, c.prob)) : 0;
      const pctStr = c.prob != null && Number.isFinite(c.prob) ? `${Math.round(prob * 100)}%` : '-';
      const parsed = parseActionDisplay(c.action);

      // Pill container
      drawRoundedRect(ctx, cx, pillY, slotW, pillH, 7);
      ctx.fillStyle = ci === 0 ? '#f8fafc' : '#f8f7f4';
      ctx.fill();

      // Inline viewer-style probability bar fill along bottom of candidate pill
      if (prob > 0.005) {
        ctx.save();
        drawRoundedRect(ctx, cx, pillY, slotW, pillH, 7);
        ctx.clip();
        ctx.fillStyle = ci === 0 ? `${m.color || '#16a34a'}22` : 'rgba(148, 163, 184, 0.14)';
        ctx.fillRect(cx, pillY, Math.round(slotW * prob), pillH);
        ctx.fillStyle = ci === 0 ? m.color || '#16a34a' : '#94a3b8';
        ctx.fillRect(cx, pillY + pillH - 3, Math.max(4, Math.round(slotW * prob)), 3);
        ctx.restore();
      }

      drawRoundedRect(ctx, cx, pillY, slotW, pillH, 7);
      ctx.strokeStyle = ci === 0 ? m.color || '#16a34a' : '#e2dcd0';
      ctx.lineWidth = ci === 0 ? 1.4 : 1;
      ctx.stroke();

      let tx = cx + 8;
      const pillMidY = pillY + pillH / 2 + 0.5;
      ctx.save();
      ctx.textBaseline = 'middle';
      const meldPieces = buildActionMeldPieces(c.action, snap.triggerPai);
      if (meldPieces) {
        const hasKakan = meldPieces.some((p) => p.kind === 'kakan-stack');
        const mtw = hasKakan ? 14.5 : meldPieces.length >= 4 ? 15.5 : 17;
        const mth = hasKakan ? 19.5 : meldPieces.length >= 4 ? 21 : 23;
        const bottomY = hasKakan
          ? pillY + pillH - 2.5
          : pillY + (pillH + mth) / 2;
        tx += drawMeldPieces(ctx, meldPieces, imgMap, tx, bottomY, mtw, mth, 0);
      } else {
        if (parsed.verb) {
          ctx.font = `800 12px ${FONT_STACK}`;
          ctx.fillStyle = parsed.verbColor;
          ctx.textAlign = 'left';
          ctx.fillText(parsed.verb, tx, pillMidY);
          tx += ctx.measureText(parsed.verb).width + 5;
        }
        if (parsed.tiles.length > 0) {
          const mtw = parsed.tiles.length >= 2 ? 17 : 18;
          const mth = parsed.tiles.length >= 2 ? 23 : 24;
          for (const tc of parsed.tiles.slice(0, 3)) {
            drawTileFace(ctx, imgMap.get(tc) ?? null, tx, pillY + (pillH - mth) / 2, mtw, mth, {
              fallbackCode: tc,
            });
            tx += mtw + 2;
          }
          // For single discard without verb, also show short Korean tile name beside image
          if (!parsed.verb && parsed.tiles.length === 1) {
            ctx.font = `${ci === 0 ? '800' : '600'} 12px ${FONT_STACK}`;
            ctx.fillStyle = '#0f172a';
            ctx.textAlign = 'left';
            ctx.fillText(formatActionKorean(c.action), tx + 2, pillMidY);
          }
        } else if (!parsed.verb) {
          ctx.font = `${ci === 0 ? '800' : '600'} 12px ${FONT_STACK}`;
          ctx.fillStyle = '#0f172a';
          ctx.textAlign = 'left';
          ctx.fillText(formatActionKorean(c.action), tx, pillMidY);
        }
      }

      ctx.font = `800 12px ${FONT_STACK}`;
      ctx.fillStyle = ci === 0 ? m.color || '#15803d' : '#475569';
      ctx.textAlign = 'right';
      ctx.fillText(pctStr, cx + slotW - 8, pillMidY);
      ctx.restore();
    });
  });

  return totalH;
}

function canonicalActKey(act: string): string {
  const raw = String(act || '').trim();
  if (!raw) return '';
  if (raw.includes(':')) {
    const [prefix] = raw.split(':', 2);
    const p = prefix.toLowerCase() === 'reach' ? 'riichi' : prefix.toLowerCase();
    const tiles = extractActionTiles(raw).join('');
    return `${p}:${tiles}`;
  }
  const low = raw.toLowerCase();
  if (low === 'pass' || low === 'none') return 'skip';
  if (low === 'reach') return 'riichi';
  return normTileCode(raw);
}

interface MatrixActionRow {
  key: string;
  action: string;
  probs: Array<number | null>;
  isBest: boolean;
  isActual: boolean;
  maxProb: number;
  primaryProb: number;
}

function buildMatrixActionRows(
  snap: NanikiruSnapshot,
  activeModels: NanikiruModelRec[],
): MatrixActionRow[] {
  const byKey = new Map<
    string,
    { key: string; action: string; probs: Array<number | null> }
  >();
  const ensure = (act: string) => {
    const key = canonicalActKey(act);
    if (!key) return null;
    let row = byKey.get(key);
    if (!row) {
      row = { key, action: act, probs: activeModels.map(() => null) };
      byKey.set(key, row);
    }
    return row;
  };

  activeModels.forEach((m, mi) => {
    for (const c of m.candidates || []) {
      if (!c?.action) continue;
      const row = ensure(c.action);
      if (!row) continue;
      const p = c.prob != null && Number.isFinite(c.prob) ? Math.max(0, Math.min(1, c.prob)) : null;
      if (p != null && (row.probs[mi] == null || p > row.probs[mi]!)) {
        row.probs[mi] = p;
      }
    }
  });

  const primaryBestKey = canonicalActKey(activeModels[0]?.bestAction || snap.bestAction);
  const actualKey = canonicalActKey(snap.actualAction);
  if (actualKey && !byKey.has(actualKey) && snap.actualAction) {
    ensure(snap.actualAction);
  }

  const allRows: MatrixActionRow[] = Array.from(byKey.values()).map((r) => {
    const nums = r.probs.filter((v): v is number => v != null);
    const maxProb = nums.length ? Math.max(...nums) : 0;
    const primaryProb = r.probs[0] ?? 0;
    return {
      ...r,
      isBest: Boolean(primaryBestKey && r.key === primaryBestKey),
      isActual: Boolean(actualKey && r.key === actualKey),
      maxProb,
      primaryProb,
    };
  });

  allRows.sort((a, b) => {
    if (b.primaryProb !== a.primaryProb) return b.primaryProb - a.primaryProb;
    if (b.maxProb !== a.maxProb) return b.maxProb - a.maxProb;
    if (a.isBest !== b.isBest) return a.isBest ? -1 : 1;
    if (a.isActual !== b.isActual) return a.isActual ? -1 : 1;
    return 0;
  });

  // Keep top 4 rows, ensuring actualAction is always included if present
  const picked = allRows.slice(0, 4);
  if (actualKey && !picked.some((r) => r.key === actualKey)) {
    const actRow = allRows.find((r) => r.key === actualKey);
    if (actRow) {
      if (picked.length >= 4) picked[3] = actRow;
      else picked.push(actRow);
    }
  }
  return picked;
}

function measureEngineMatrixHeight(
  snap: NanikiruSnapshot,
  activeModels: NanikiruModelRec[],
): number {
  if (activeModels.length === 0) return 76;
  const rows = buildMatrixActionRows(snap, activeModels);
  const headerH = 44;
  const barH = activeModels.length <= 3 ? 7 : activeModels.length <= 5 ? 6 : 5;
  const barGap = 3;
  const stackH = activeModels.length * barH + Math.max(0, activeModels.length - 1) * barGap;
  const rowH = Math.max(46, stackH + 18);
  const rowGap = 7;
  return headerH + Math.max(1, rows.length) * rowH + Math.max(0, rows.length - 1) * rowGap + 14;
}

function drawEngineMatrixSummarySection(
  ctx: CanvasRenderingContext2D,
  snap: NanikiruSnapshot,
  imgMap: Map<string, HTMLImageElement | null>,
  x: number,
  y: number,
  w: number,
  activeModels: NanikiruModelRec[],
): number {
  const totalH = measureEngineMatrixHeight(snap, activeModels);

  drawRoundedRect(ctx, x, y, w, totalH, 12);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  if (activeModels.length === 0) {
    ctx.font = `800 13.5px ${FONT_STACK}`;
    ctx.fillStyle = '#1e293b';
    ctx.textAlign = 'left';
    ctx.fillText(nk4('AI 추천 타패', 'AI 推奨打牌', 'AI Recommended Moves', 'AI 推薦捨牌'), x + 16, y + 24);
    ctx.font = `600 13px ${FONT_STACK}`;
    ctx.fillStyle = '#64748b';
    ctx.fillText(nk4('이 국면에 AI 판단 데이터가 없습니다.', 'この局面のAI判断データがありません。', 'No AI evaluation data for this turn.', '此局面無 AI 判斷資料。'), x + 16, y + 52);
    return totalH;
  }

  const rows = buildMatrixActionRows(snap, activeModels);
  const headerH = 44;
  const barH = activeModels.length <= 3 ? 7 : activeModels.length <= 5 ? 6 : 5;
  const barGap = 3;
  const stackH = activeModels.length * barH + Math.max(0, activeModels.length - 1) * barGap;
  const rowH = Math.max(46, stackH + 18);
  const rowGap = 7;

  const nModels = activeModels.length;
  const pctColW = nModels <= 3 ? 76 : nModels <= 5 ? 68 : 58;
  const pctTotalW = nModels * pctColW;
  const pctStartX = x + w - 16 - pctTotalW;
  const actColX = x + 16;
  const barColX = x + 166;
  const barColW = Math.max(120, pctStartX - barColX - 18);

  // Header row (matching viewer's Engine Comparison table header!)
  ctx.font = `700 12px ${FONT_STACK}`;
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'left';
  ctx.fillText(nk4('액션', '選択', 'Action', '動作'), actColX + 6, y + 27);

  // Primary model dot + label above bars
  const primaryM = activeModels[0];
  ctx.fillStyle = primaryM.color || '#22c55e';
  ctx.beginPath();
  ctx.arc(barColX + 5, y + 23, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `800 12.5px ${FONT_STACK}`;
  ctx.fillStyle = primaryM.color || '#1e293b';
  ctx.textAlign = 'left';
  ctx.fillText(primaryM.label, barColX + 14, y + 27);

  // Right column headers: colored top line + model name (just like screenshot!)
  activeModels.forEach((m, mi) => {
    const colCx = pctStartX + mi * pctColW + pctColW / 2;
    const isMiai = m.id.toLowerCase().includes('miai');
    const lineW = Math.min(34, pctColW - 14);
    const lineX = colCx - lineW / 2;
    const lineY = y + 10;
    if (isMiai) {
      const grad = ctx.createLinearGradient(lineX, lineY, lineX + lineW, lineY);
      grad.addColorStop(0, m.color || '#059669');
      grad.addColorStop(1, '#ec4899');
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = m.color || '#2563eb';
    }
    drawRoundedRect(ctx, lineX, lineY, lineW, 3, 1.5);
    ctx.fill();

    const shortLbl =
      m.label.length > 8 && m.shortLabel ? m.shortLabel : m.label.replace(/^Epsilon\s+/i, '');
    ctx.font = `800 ${nModels >= 5 ? 11 : 12}px ${FONT_STACK}`;
    ctx.fillStyle = m.color || '#1e293b';
    ctx.textAlign = 'center';
    ctx.fillText(shortLbl, colCx, y + 31);
  });

  // Subtle divider line below header
  ctx.strokeStyle = '#e8e1d4';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + 12, y + headerH - 4);
  ctx.lineTo(x + w - 12, y + headerH - 4);
  ctx.stroke();

  // Compute each model's top action key so its column highlights its #1 pick in model color
  const modelBestKeys = activeModels.map((m) =>
    canonicalActKey(m.bestAction || m.candidates[0]?.action || ''),
  );

  // Action rows
  let ry = y + headerH + 2;
  for (const row of rows) {
    // Row border & subtle tint (green for AI best, red for actual mismatch)
    drawRoundedRect(ctx, x + 12, ry, w - 24, rowH, 9);
    if (row.isBest) {
      ctx.fillStyle = 'rgba(22, 163, 74, 0.06)';
      ctx.fill();
      ctx.strokeStyle = '#16a34a';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    } else if (row.isActual) {
      ctx.fillStyle = 'rgba(220, 38, 38, 0.05)';
      ctx.fill();
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 1.8;
      ctx.stroke();
    } else {
      ctx.fillStyle = '#faf8f4';
      ctx.fill();
      ctx.strokeStyle = '#e5ded0';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Left: authentic meld block (5_46 / sideways Pon / stacked Kakan / Ankan) or verb + tiles
    const parsedAct = parseActionDisplay(row.action);
    const rowMidY = ry + rowH / 2;
    const txtMidY = rowMidY + 0.5;
    let ax = actColX + 6;
    ctx.save();
    ctx.textBaseline = 'middle';
    const rowMeldPieces = buildActionMeldPieces(row.action, snap.triggerPai);
    if (rowMeldPieces) {
      const hasKakan = rowMeldPieces.some((p) => p.kind === 'kakan-stack');
      const tw = hasKakan ? 19 : rowMeldPieces.length >= 4 ? 21 : 23;
      const th = hasKakan ? 25 : rowMeldPieces.length >= 4 ? 28 : 31;
      const bottomY = hasKakan ? rowMidY + tw + 1 : rowMidY + th / 2;
      ax += drawMeldPieces(ctx, rowMeldPieces, imgMap, ax, bottomY, tw, th, 0);
      if (row.isActual && ax + 24 < barColX) {
        ctx.font = `800 10px ${FONT_STACK}`;
        ctx.fillStyle = row.isBest ? '#15803d' : '#dc2626';
        ctx.textAlign = 'left';
        ctx.fillText(row.isBest ? nk4('일치', '一致', 'Match', '一致') : nk4('실제', '実戦', 'Play', '實戰'), ax + 5, txtMidY);
      }
    } else {
      if (parsedAct.verb) {
        ctx.font = `800 12.5px ${FONT_STACK}`;
        ctx.fillStyle = parsedAct.verbColor;
        ctx.textAlign = 'left';
        ctx.fillText(parsedAct.verb, ax, txtMidY);
        ax += ctx.measureText(parsedAct.verb).width + 6;
      }
      if (parsedAct.tiles.length > 0) {
        const tw = parsedAct.tiles.length >= 2 ? 23 : 26;
        const th = parsedAct.tiles.length >= 2 ? 31 : 35;
        for (const tc of parsedAct.tiles.slice(0, 3)) {
          drawTileFace(ctx, imgMap.get(tc) ?? null, ax, rowMidY - th / 2, tw, th, {
            fallbackCode: tc,
          });
          ax += tw + 2;
        }
        if (row.isActual && ax + 24 < barColX) {
          ctx.font = `800 10px ${FONT_STACK}`;
          ctx.fillStyle = row.isBest ? '#15803d' : '#dc2626';
          ctx.textAlign = 'left';
          ctx.fillText(row.isBest ? nk4('일치', '一致', 'Match', '一致') : nk4('실제', '実戦', 'Play', '實戰'), ax + 3, txtMidY);
        }
      } else if (!parsedAct.verb) {
        ctx.font = `800 12.5px ${FONT_STACK}`;
        ctx.fillStyle = '#1e293b';
        ctx.textAlign = 'left';
        ctx.fillText(formatActionKorean(row.action), ax, txtMidY);
      } else if (row.isActual && ax + 24 < barColX) {
        ctx.font = `800 10px ${FONT_STACK}`;
        ctx.fillStyle = row.isBest ? '#15803d' : '#dc2626';
        ctx.textAlign = 'left';
        ctx.fillText(row.isBest ? nk4('일치', '一致', 'Match', '一致') : nk4('실제', '実戦', 'Play', '實戰'), ax, txtMidY);
      }
    }
    ctx.restore();

    // Middle: stacked horizontal probability bars (1 per model, matching screenshot!)
    const stackTopY = rowMidY - stackH / 2;
    activeModels.forEach((m, mi) => {
      const by = stackTopY + mi * (barH + barGap);
      const p = row.probs[mi] ?? 0;

      // Track
      drawRoundedRect(ctx, barColX, by, barColW, barH, barH / 2);
      ctx.fillStyle = '#ece6db';
      ctx.fill();

      // Filled bar
      if (p >= 0.005) {
        const fw = Math.max(barH, Math.round(barColW * Math.min(1, p)));
        drawRoundedRect(ctx, barColX, by, fw, barH, barH / 2);
        const isMiai = m.id.toLowerCase().includes('miai');
        if (isMiai && fw > 16) {
          const grad = ctx.createLinearGradient(barColX, by, barColX + fw, by);
          grad.addColorStop(0, m.color || '#059669');
          grad.addColorStop(0.7, m.color || '#059669');
          grad.addColorStop(1, '#ec4899');
          ctx.fillStyle = grad;
        } else {
          ctx.fillStyle = m.color || '#2563eb';
        }
        ctx.fill();
      }
    });

    // Right: aligned percentage columns (exact same txtMidY center baseline!)
    ctx.save();
    ctx.textBaseline = 'middle';
    activeModels.forEach((m, mi) => {
      const colCx = pctStartX + mi * pctColW + pctColW / 2;
      const p = row.probs[mi];
      const pctTxt = p != null ? `${Math.round(p * 100)}%` : '-';
      const isModelTop = Boolean(modelBestKeys[mi] && row.key === modelBestKeys[mi] && (p ?? 0) > 0);
      ctx.font = `${isModelTop || (p ?? 0) >= 0.1 ? '800' : '600'} ${nModels >= 5 ? 12.5 : 14}px ${FONT_STACK}`;
      ctx.fillStyle = isModelTop
        ? m.color || '#15803d'
        : p != null && p >= 0.1
          ? '#0f172a'
          : '#64748b';
      ctx.textAlign = 'center';
      ctx.fillText(pctTxt, colCx, txtMidY);
    });
    ctx.restore();

    ry += rowH + rowGap;
  }

  return totalH;
}

export async function renderNanikiruCanvas(
  snap: NanikiruSnapshot,
  viewMode: NanikiruViewMode,
  options?: Partial<NanikiruRenderOptions>,
): Promise<HTMLCanvasElement> {
  const allAvail = snap.allModels.length > 0 ? snap.allModels : snap.primaryModel ? [snap.primaryModel] : [];
  const opts: NanikiruRenderOptions = {
    barScope: options?.barScope ?? (allAvail.length > 1 ? 'all' : 'current'),
    selectedModelIds: options?.selectedModelIds ?? allAvail.map((m) => m.id),
    hideNicknames: Boolean(options?.hideNicknames),
    summaryStyle: options?.summaryStyle ?? 'matrix',
  };
  const activeModels = resolveModelsForRender(snap, opts);

  const codes = collectNeededTileCodes(snap);
  const loaded = await Promise.all(codes.map(async (c) => [c, await loadTileImg(c)] as const));
  const imgMap = new Map<string, HTMLImageElement | null>(loaded);

  const W = 940;
  const pad = 12;
  const innerW = W - pad * 2;
  const headH = 40;
  const hideNicks = opts.hideNicknames;
  const cbW = 240;
  const cbH = 220;
  const topHalf = hideNicks ? 344 : 366;
  const botHalf = 284;
  const boardH = topHalf + botHalf;
  const hasMultiLegend = activeModels.length > 1;
  const outerNickH = !hideNicks ? 26 : 0;
  const handQuizH = 10 + 78 + 12 + outerNickH;
  const handAnsH = (hasMultiLegend ? 24 : 0) + 80 + 78 + 26 + outerNickH;
  const summaryH =
    opts.summaryStyle === 'matrix'
      ? measureEngineMatrixHeight(snap, activeModels)
      : 34 + Math.max(1, activeModels.length) * 40 + 10;
  const bothDividerH = 92;
  const watermarkH = 18;

  let totalH = pad + headH + 6 + boardH + 4;
  if (viewMode === 'quiz') {
    totalH += handQuizH + watermarkH + pad;
  } else if (viewMode === 'answer') {
    totalH += handAnsH + 8 + summaryH + watermarkH + pad;
  } else {
    totalH += handQuizH + bothDividerH + handAnsH + 8 + summaryH + watermarkH + pad;
  }

  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * dpr;
  canvas.height = totalH * dpr;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(dpr, dpr);

  // Outer warm mat background
  ctx.fillStyle = '#efe8d8';
  ctx.fillRect(0, 0, W, totalH);

  // Header strip
  const rt = roundTypeText(snap.roundType);
  drawRoundedRect(ctx, pad, pad, innerW, headH, 10);
  ctx.fillStyle = '#faf7f0';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  let hx = pad + 14;
  const hy = pad + headH / 2;

  // Mode badge (4P / 3P)
  const modeLbl = snap.mode.toUpperCase();
  drawRoundedRect(ctx, hx, hy - 11.5, 36, 23, 11.5);
  ctx.fillStyle = snap.mode === '3p' ? '#fef3c7' : '#cffafe';
  ctx.fill();
  ctx.strokeStyle = snap.mode === '3p' ? '#d97706' : '#0891b2';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.font = `800 11.5px ${FONT_STACK}`;
  ctx.fillStyle = snap.mode === '3p' ? '#b45309' : '#0e7490';
  ctx.textAlign = 'center';
  ctx.fillText(modeLbl, hx + 18, hy + 4);
  hx += 44;

  // Round type badge (monochrome 동풍전 / 반장전 / 일국전)
  ctx.font = `800 11.5px ${FONT_STACK}`;
  const rtW = ctx.measureText(rt.label).width + 16;
  drawRoundedRect(ctx, hx, hy - 11.5, rtW, 23, 6);
  ctx.fillStyle = rt.bg;
  ctx.fill();
  ctx.strokeStyle = rt.border;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = rt.fg;
  ctx.textAlign = 'center';
  ctx.fillText(rt.label, hx + rtW / 2, hy + 4);
  hx += rtW + 10;

  // Round & turn text
  const turnTxt = snap.turn != null ? nk4(`${snap.turn}순`, `${snap.turn}巡`, `T${snap.turn}`, `${snap.turn}巡`) : '';
  const remTxt = snap.remaining != null ? nk4(`남은 패 ${snap.remaining}장`, `残り ${snap.remaining}枚`, `${snap.remaining} left`, `剩餘 ${snap.remaining}張`) : '';
  const metaTitle = [snap.roundTitle, turnTxt, remTxt].filter(Boolean).join(' · ');
  ctx.font = `800 14.5px ${FONT_STACK}`;
  ctx.fillStyle = '#1f1912';
  ctx.textAlign = 'left';
  ctx.fillText(metaTitle, hx, hy + 5);

  // Right tag (NO "(정답)" text)
  const tagTxt =
    viewMode === 'quiz'
      ? nk4('나니키루', '何切る', 'Quiz', '何切')
      : viewMode === 'answer'
        ? nk4('나니키루 결과', '何切る結果', 'AI Result', '何切結果')
        : nk4('나니키루 + 결과', '何切る + 結果', 'Quiz + Result', '何切 + 結果');
  ctx.font = `800 12px ${FONT_STACK}`;
  const tagW = ctx.measureText(tagTxt).width + 20;
  drawRoundedRect(ctx, pad + innerW - tagW - 12, hy - 12, tagW, 24, 12);
  ctx.fillStyle = viewMode === 'quiz' ? '#1e293b' : '#15803d';
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(tagTxt, pad + innerW - tagW / 2 - 12, hy + 4.5);

  // Tabletop card
  const boardY = pad + headH + 6;
  drawRoundedRect(ctx, pad, boardY, innerW, boardH, 14);
  ctx.fillStyle = '#f5f0e4';
  ctx.fill();
  ctx.strokeStyle = '#d4c9b4';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  const cx = pad + innerW / 2;
  const cy = boardY + topHalf;

  // Center compass box (Simple UI scale)
  drawRoundedRect(ctx, cx - cbW / 2, cy - cbH / 2, cbW, cbH, 14);
  ctx.fillStyle = '#e2dac9';
  ctx.fill();
  ctx.strokeStyle = '#c3b79f';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Inside center box: Round type pill (monochrome)
  ctx.font = `800 11.5px ${FONT_STACK}`;
  const inRtW = ctx.measureText(rt.label).width + 14;
  drawRoundedRect(ctx, cx - inRtW / 2, cy - 75, inRtW, 20, 5);
  ctx.fillStyle = rt.bg;
  ctx.fill();
  ctx.strokeStyle = rt.border;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = rt.fg;
  ctx.textAlign = 'center';
  ctx.fillText(rt.label, cx, cy - 61);

  // Dora markers (5 slots — large & crisp)
  const doraW = hideNicks ? 29 : 28;
  const doraH = hideNicks ? 39 : 38;
  const doraGap = 3;
  const doraTotalW = 5 * doraW + 4 * doraGap;
  for (let i = 0; i < 5; i++) {
    const dx = cx - doraTotalW / 2 + i * (doraW + doraGap);
    const dy = cy - 48;
    const dm = snap.doraMarkers[i];
    if (dm) {
      const dc = normTileCode(dm);
      drawTileFace(ctx, imgMap.get(dc) ?? null, dx, dy, doraW, doraH, { fallbackCode: dc });
    } else {
      drawTileFace(ctx, null, dx, dy, doraW, doraH, { back: true });
    }
  }

  ctx.font = `900 19.5px ${FONT_STACK}`;
  ctx.fillStyle = '#1c1610';
  ctx.textAlign = 'center';
  ctx.fillText(snap.roundTitle, cx, cy + 16);

  ctx.font = `700 13.5px ${FONT_STACK}`;
  ctx.fillStyle = '#4a3f32';
  ctx.fillText(remTxt, cx, cy + 37);

  ctx.font = `700 12px ${FONT_STACK}`;
  ctx.fillStyle = '#5c4e3d';
  ctx.fillText(
    nk4(
      `본장 ×${snap.honba}   공탁 ×${snap.kyotaku}`,
      `本場 ×${snap.honba}   供託 ×${snap.kyotaku}`,
      `Honba ×${snap.honba}   Riichi ×${snap.kyotaku}`,
      `本場 ×${snap.honba}   供託 ×${snap.kyotaku}`,
    ),
    cx,
    cy + 56,
  );

  // Physical 4-seat table angles: 0=Bottom(Self), 1=Right(Shimo), 2=Across(Toimen), 3=Left(Kami).
  // In 3P (sanma), seats 0/1/2 occupy physical seats 0..2 and seat 3 stays empty (identical to viewer.js):
  //   - seat 0: Bottom=0, Right=1, Across=2
  //   - seat 1: Bottom=1, Right=2, Left=0
  //   - seat 2: Bottom=2, Across=0, Left=1
  const pnum = snap.mode === '3p' ? 3 : 4;
  const relMap: Array<{ rel: 0 | 1 | 2 | 3; seatIdx: number }> = [];
  for (let tableOff = 0; tableOff < 4; tableOff++) {
    const s = (snap.seat + tableOff) % 4;
    if (s < pnum) {
      relMap.push({ rel: tableOff as 0 | 1 | 2 | 3, seatIdx: s });
    }
  }

  const relRoleLabel: Record<0 | 1 | 2 | 3, string> = {
    0: nk4('플레이어', '自家', 'Player', '自家'),
    1: nk4('하가', '下家', 'Right', '下家'),
    2: nk4('대면', '対面', 'Across', '對家'),
    3: nk4('상가', '上家', 'Left', '上家'),
  };

  const drawSeatRiverAndInfo = (rel: 0 | 1 | 2 | 3, seatIdx: number) => {
    const angle = rel === 0 ? 0 : rel === 1 ? -Math.PI / 2 : rel === 2 ? Math.PI : Math.PI / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    // Compass wind + score inside center box inner edge
    const wind = snap.seatWinds[seatIdx] || '';
    const score = snap.scores[seatIdx] ?? 25000;
    const isOya = seatIdx === snap.oya;
    const isRiichi = Boolean(snap.riichi[seatIdx]);
    const innerEdgeY = rel === 0 || rel === 2 ? cbH / 2 : cbW / 2;

    ctx.font = `800 14px ${FONT_STACK}`;
    ctx.fillStyle = isOya ? '#b91c1c' : '#26201a';
    ctx.textAlign = 'center';
    ctx.fillText(`${wind} ${score.toLocaleString()}`, 0, innerEdgeY - 9);

    // Riichi stick right outside center box
    if (isRiichi) {
      drawRoundedRect(ctx, -32, innerEdgeY + 4, 64, 8, 4);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#9e917d';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(0, innerEdgeY + 8, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Large Simple-UI scale river tiles (36 x 48, fills tightly right up to hand!)
    const river = snap.rivers[seatIdx] || [];
    const tw = 36;
    const th = 48;
    const rgap = 2;
    const startX = -((6 * tw + 5 * rgap) / 2);
    const startY = innerEdgeY + 13;

    let rowX = startX;
    let curRow = 0;
    river.forEach((rv, rIdx) => {
      const targetRow = rIdx < 6 ? 0 : rIdx < 12 ? 1 : 2;
      if (targetRow !== curRow) {
        curRow = targetRow;
        rowX = startX;
      }
      const ry = startY + curRow * (th + 2);
      const code = normTileCode(rv.tile);
      const isLast = snap.lastDiscard && snap.lastDiscard.seat === seatIdx && snap.lastDiscard.idx === rIdx;
      if (rv.riichi) {
        drawTileFace(ctx, imgMap.get(code) ?? null, rowX + (th - tw) / 2, ry + (th - tw) / 2, tw, th, {
          dim: Boolean(rv.tsumogiri),
          rotate: -Math.PI / 2,
          highlight: isLast ? '#ea580c' : undefined,
          fallbackCode: code,
        });
        rowX += th + rgap;
      } else {
        drawTileFace(ctx, imgMap.get(code) ?? null, rowX, ry, tw, th, {
          dim: Boolean(rv.tsumogiri),
          highlight: isLast ? '#ea580c' : undefined,
          fallbackCode: code,
        });
        rowX += tw + rgap;
      }
    });

    const rawName = snap.seatNames[seatIdx] || `P${seatIdx + 1}`;
    const kitaCnt = snap.kitas[seatIdx] || 0;
    const melds = snap.melds[seatIdx] || [];

    // Opponent concealed hand backs — same scale as river tiles (32 x 44), matching real viewer!
    if (rel !== 0) {
      const closedCount = Math.max(1, 13 - melds.length * 3);
      const bw = 32;
      const bh = 44;
      const bgap = 1.5;
      const backY = rel === 2 ? 286 : (hideNicks ? 396 : 368);
      const backsTotalW = closedCount * bw + (closedCount - 1) * bgap;
      const startBackX = melds.length > 0 ? -backsTotalW / 2 - 58 : -backsTotalW / 2;
      for (let bi = 0; bi < closedCount; bi++) {
        drawTileFace(ctx, null, startBackX + bi * (bw + bgap), backY, bw, bh, { back: true });
      }
    }

    // Melds cleanly tucked beside opponent hand with authentic sideways called tiles & stacked Shouminkan (소명깡)!
    if (melds.length > 0 && rel !== 0) {
      const mtw = 27;
      const mth = 37;
      const meldBottomY = (rel === 2 ? 286 : (hideNicks ? 396 : 368)) + 44;
      let mxRight = rel === 2 ? 434 : 272;
      for (const m of melds) {
        const pieces = buildMeldVisualPieces(m);
        const mw = measureMeldPiecesWidth(pieces, mtw, mth, 1.5);
        mxRight -= mw;
        drawMeldPieces(ctx, pieces, imgMap, mxRight, meldBottomY, mtw, mth, 1.5);
        mxRight -= 7;
      }
    }

    // Opponent nameplate badge placed OUTSIDE the opponent's hand (never between river & hand!)
    // Player (rel === 0) nameplate is drawn outside/below the bottom hand tray in drawHandSection.
    if (!hideNicks && rel !== 0) {
      const pillY = rel === 2 ? 346 : 431;
      ctx.save();
      ctx.translate(0, pillY);
      if (rel === 2) {
        ctx.rotate(Math.PI);
      }
      const kitaWord = nk4('북', '北', 'Kita', '北');
      const labelStr = `${rawName}${kitaCnt > 0 ? ` · ${kitaWord}×${kitaCnt}` : ''}`;
      ctx.font = `700 11.5px ${FONT_STACK}`;
      const nw = Math.min(200, ctx.measureText(labelStr).width + 18);
      drawRoundedRect(ctx, -nw / 2, -10, nw, 20, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = '#c9bda6';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#26201a';
      ctx.textAlign = 'center';
      ctx.fillText(labelStr, 0, 4);
      ctx.restore();
    } else if (hideNicks && kitaCnt > 0) {
      const kitaX = rel === 0 ? 195 : rel === 2 ? 200 : 180;
      const kitaY = rel === 0 ? 264 : rel === 2 ? 264 : 368;
      ctx.save();
      ctx.translate(kitaX, kitaY);
      if (rel === 2) ctx.rotate(Math.PI);
      const kStr = `${nk4('북', '北', 'Kita', '北')}×${kitaCnt}`;
      ctx.font = `800 11px ${FONT_STACK}`;
      const kw = ctx.measureText(kStr).width + 14;
      drawRoundedRect(ctx, -kw / 2, -9, kw, 18, 9);
      ctx.fillStyle = '#fffdf9';
      ctx.fill();
      ctx.strokeStyle = '#c9bda6';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#1c1610';
      ctx.textAlign = 'center';
      ctx.fillText(kStr, 0, 3.5);
      ctx.restore();
    }

    ctx.restore();
  };

  for (const { rel, seatIdx } of relMap) {
    drawSeatRiverAndInfo(rel, seatIdx);
  }

  // Hand & Result sections (tightly seated right below tabletop!)
  let curY = boardY + boardH + 4;
  const drawSummary = (sy: number) =>
    opts.summaryStyle === 'matrix'
      ? drawEngineMatrixSummarySection(ctx, snap, imgMap, pad, sy, innerW, activeModels)
      : drawModelsSummarySection(ctx, snap, imgMap, pad, sy, innerW, activeModels);

  if (viewMode === 'quiz') {
    curY += drawHandSection(ctx, snap, imgMap, pad, curY, innerW, false, activeModels, hideNicks);
  } else if (viewMode === 'answer') {
    curY += drawHandSection(ctx, snap, imgMap, pad, curY, innerW, true, activeModels, hideNicks) + 8;
    curY += drawSummary(curY);
  } else {
    curY += drawHandSection(ctx, snap, imgMap, pad, curY, innerW, false, activeModels, hideNicks);

    // Subtle spoiler-buffer separator between Question and Result
    const divMidY = curY + bothDividerH / 2;
    ctx.save();
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = '#c8bca6';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(pad + 24, divMidY);
    ctx.lineTo(pad + innerW - 24, divMidY);
    ctx.stroke();
    ctx.restore();

    const divLbl = nk4('▼  결과', '▼  結果', '▼  Result', '▼  結果');
    ctx.font = `800 13px ${FONT_STACK}`;
    const divPillW = ctx.measureText(divLbl).width + 28;
    const divPillH = 28;
    drawRoundedRect(ctx, pad + (innerW - divPillW) / 2, divMidY - divPillH / 2, divPillW, divPillH, 14);
    ctx.fillStyle = '#faf7f0';
    ctx.fill();
    ctx.strokeStyle = '#b9ae9a';
    ctx.lineWidth = 1.3;
    ctx.stroke();
    ctx.fillStyle = '#1c1610';
    ctx.textAlign = 'center';
    ctx.fillText(divLbl, pad + innerW / 2, divMidY + 4.5);

    curY += bothDividerH;
    curY += drawHandSection(ctx, snap, imgMap, pad, curY, innerW, true, activeModels, hideNicks) + 8;
    curY += drawSummary(curY);
  }

  // Subtle bottom-right brand + site URL watermark
  const wmText = getNanikiruWatermarkText();
  ctx.save();
  ctx.font = `600 10.5px ${FONT_STACK}`;
  ctx.fillStyle = 'rgba(74, 62, 46, 0.72)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  const wmX = pad + innerW - 4;
  const wmY = totalH - Math.max(7, pad - 4);
  ctx.fillText(wmText, wmX, wmY);
  const tw = ctx.measureText(wmText).width;
  ctx.beginPath();
  ctx.arc(wmX - tw - 7, wmY - 3.5, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(8, 145, 178, 0.75)';
  ctx.fill();
  ctx.restore();

  return canvas;
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('PNG 이미지 생성에 실패했습니다.'));
    }, 'image/png');
  });
}

async function copyBlobToClipboard(blob: Blob): Promise<boolean> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    }
  } catch {
    // fallback false
  }
  return false;
}

function triggerPngDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

export function openNanikiruShareModal(
  snap: NanikiruSnapshot,
  opts?: { initialMode?: NanikiruViewMode; showToast?: (msg: string) => void },
): void {
  document.getElementById('pr-nanikiru-modal')?.remove();
  const showToast = opts?.showToast || (() => {});
  const allAvail = snap.allModels.length > 0 ? snap.allModels : snap.primaryModel ? [snap.primaryModel] : [];

  let activeMode: NanikiruViewMode = opts?.initialMode ?? 'quiz';
  let barScope: NanikiruBarScope = allAvail.length > 1 ? 'all' : 'current';
  let summaryStyle: NanikiruSummaryStyle = 'matrix';
  const selectedIds = new Set<string>(allAvail.map((m) => m.id));
  let hideNicknames = false;
  let renderSeq = 0;

  const cache = new Map<string, { blob: Blob; dataUrl: string }>();

  const cacheKeyFor = (m: NanikiruViewMode): string =>
    `${m}|${barScope}|${summaryStyle}|${Array.from(selectedIds).sort().join(',')}|${hideNicknames ? 1 : 0}`;

  const backdrop = document.createElement('div');
  backdrop.id = 'pr-nanikiru-modal';
  backdrop.className = 'pr-nk-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', '나니키루 이미지');

  const modelChipsHtml =
    allAvail.length > 0
      ? allAvail
          .map(
            (m) => `
              <button type="button" class="pr-nk-mchip is-on" data-nk-model-id="${m.id.replace(/"/g, '&quot;')}">
                <span class="pr-nk-mchip-dot" style="background:${m.color || '#22c55e'}"></span>
                <span>${m.label}</span>
              </button>
            `,
          )
          .join('')
      : '';

  backdrop.innerHTML = `
    <div class="pr-nk-dialog">
      <div class="pr-nk-head">
        <div>
          <strong>나니키루 이미지</strong>
          <span class="pr-nk-sub">${snap.mode.toUpperCase()} · ${roundTypeText(snap.roundType).label} · ${snap.roundTitle}</span>
        </div>
        <button type="button" class="pr-btn pr-btn-xs" id="pr-nk-close" aria-label="닫기">✕</button>
      </div>

      <div class="pr-nk-tabs" role="tablist">
        <button type="button" class="pr-nk-tab" data-nk-mode="quiz">나니키루</button>
        <button type="button" class="pr-nk-tab" data-nk-mode="answer">나니키루 결과</button>
        <button type="button" class="pr-nk-tab" data-nk-mode="both">문제 + 결과</button>
      </div>

      <div class="pr-nk-opts">
        <div class="pr-nk-opt-row" id="pr-nk-bar-row">
          <span class="pr-nk-opt-lbl">추천도</span>
          <div class="pr-nk-seg" role="group" aria-label="추천도 표시 모델">
            <button type="button" class="pr-nk-seg-btn${barScope === 'current' ? ' is-active' : ''}" data-nk-scope="current">현재 모델만</button>
            <button type="button" class="pr-nk-seg-btn${barScope === 'all' ? ' is-active' : ''}" data-nk-scope="all">전체 모델</button>
            <button type="button" class="pr-nk-seg-btn" data-nk-scope="custom">특정 모델</button>
          </div>
          <span class="pr-nk-opt-lbl">추천 UI</span>
          <div class="pr-nk-seg" role="group" aria-label="추천 타패 표시 형식">
            <button type="button" class="pr-nk-seg-btn is-active" data-nk-summary="matrix">엔진 비교</button>
            <button type="button" class="pr-nk-seg-btn" data-nk-summary="rows">모델별</button>
          </div>
          <label class="pr-nk-check">
            <input type="checkbox" id="pr-nk-hide-nick" />
            <span>닉네임 가리기</span>
          </label>
        </div>
        <div class="pr-nk-model-picker hidden" id="pr-nk-model-picker">
          ${modelChipsHtml}
        </div>
      </div>

      <div class="pr-nk-preview-box">
        <div class="pr-nk-loading" id="pr-nk-loading">이미지 생성 중…</div>
        <img id="pr-nk-img" class="pr-nk-img hidden" alt="나니키루 미리보기" />
      </div>

      <div class="pr-nk-actions">
        <button type="button" class="pr-btn pr-btn-sm pr-btn-primary" id="pr-nk-copy-img">클립보드에 이미지 복사</button>
        <button type="button" class="pr-btn pr-btn-sm" id="pr-nk-download">PNG 저장</button>
        <button type="button" class="pr-btn pr-btn-sm hidden" id="pr-nk-web-share">모바일 공유</button>
      </div>
    </div>
  `;

  document.body.appendChild(backdrop);
  translateDomTree(backdrop, getSavedLang());

  const imgEl = backdrop.querySelector('#pr-nk-img') as HTMLImageElement;
  const loadEl = backdrop.querySelector('#pr-nk-loading') as HTMLElement;
  const shareBtn = backdrop.querySelector('#pr-nk-web-share') as HTMLButtonElement;
  const modelPickerEl = backdrop.querySelector('#pr-nk-model-picker') as HTMLElement;
  const dialogEl = backdrop.querySelector('.pr-nk-dialog') as HTMLElement | null;
  const previewBoxEl = backdrop.querySelector('.pr-nk-preview-box') as HTMLElement | null;
  const barScopeBtns = backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-scope]');
  const summaryStyleBtns = backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-summary]');
  const hideNickEl = backdrop.querySelector('#pr-nk-hide-nick') as HTMLInputElement;

  const fitPreviewImage = () => {
    if (!dialogEl || !previewBoxEl) return;
    const maxDialogH = Math.floor(window.innerHeight * 0.94);
    const ds = window.getComputedStyle(dialogEl);
    const padY = (parseFloat(ds.paddingTop) || 0) + (parseFloat(ds.paddingBottom) || 0);
    const rowGap = parseFloat(ds.rowGap || ds.gap) || 8;
    const children = Array.from(dialogEl.children) as HTMLElement[];
    let nonPreviewH = padY + Math.max(0, children.length - 1) * rowGap;
    for (const ch of children) {
      if (ch === previewBoxEl) continue;
      nonPreviewH += ch.offsetHeight;
    }
    const ps = window.getComputedStyle(previewBoxEl);
    const pPadY = (parseFloat(ps.paddingTop) || 0) + (parseFloat(ps.paddingBottom) || 0);
    const availH = Math.max(160, Math.floor(maxDialogH - nonPreviewH - pPadY - 4));
    imgEl.style.maxHeight = `${availH}px`;
  };

  const onResize = () => fitPreviewImage();
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      close();
    }
  };
  const close = () => {
    window.removeEventListener('resize', onResize);
    window.removeEventListener('keydown', onKeyDown);
    backdrop.remove();
  };
  window.addEventListener('resize', onResize);
  window.addEventListener('keydown', onKeyDown);
  imgEl.addEventListener('load', fitPreviewImage);

  const fileNameForMode = (m: NanikiruViewMode) => {
    const safeRound = (snap.roundTitle || 'round').replace(/\s+/g, '');
    const suffix = m === 'quiz' ? 'nanikiru' : m === 'answer' ? 'nanikiru-result' : 'nanikiru-full';
    return `${suffix}-${snap.mode}-${safeRound}.png`;
  };

  const syncOptionUi = () => {
    const showBarControls = activeMode !== 'quiz' && allAvail.length > 0;
    barScopeBtns.forEach((b) => {
      b.classList.toggle('is-active', b.dataset.nkScope === barScope);
      b.disabled = !showBarControls;
    });
    summaryStyleBtns.forEach((b) => {
      b.classList.toggle('is-active', b.dataset.nkSummary === summaryStyle);
      b.disabled = !showBarControls;
    });
    modelPickerEl.classList.toggle('hidden', !showBarControls || barScope !== 'custom');
    backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-model-id]').forEach((b) => {
      const id = b.dataset.nkModelId || '';
      b.classList.toggle('is-on', selectedIds.has(id));
    });
    fitPreviewImage();
  };

  const ensureRendered = async (m: NanikiruViewMode): Promise<{ blob: Blob; dataUrl: string }> => {
    const key = cacheKeyFor(m);
    const hit = cache.get(key);
    if (hit) return hit;
    const canvas = await renderNanikiruCanvas(snap, m, {
      barScope,
      selectedModelIds: Array.from(selectedIds),
      hideNicknames,
      summaryStyle,
    });
    const blob = await canvasToBlob(canvas);
    const dataUrl = canvas.toDataURL('image/png');
    const entry = { blob, dataUrl };
    if (cache.size > 16) cache.clear();
    cache.set(key, entry);
    return entry;
  };

  const renderPreview = async () => {
    const mySeq = ++renderSeq;
    backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-mode]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.nkMode === activeMode);
    });
    syncOptionUi();
    loadEl.textContent = translateText('이미지 생성 중…', getSavedLang());
    loadEl.classList.remove('hidden');
    try {
      const { blob, dataUrl } = await ensureRendered(activeMode);
      if (mySeq !== renderSeq) return;
      imgEl.src = dataUrl;
      imgEl.classList.remove('hidden');
      loadEl.classList.add('hidden');
      fitPreviewImage();
      requestAnimationFrame(fitPreviewImage);

      try {
        const testFile = new File([blob], fileNameForMode(activeMode), { type: 'image/png' });
        if (
          typeof navigator !== 'undefined' &&
          typeof navigator.canShare === 'function' &&
          navigator.canShare({ files: [testFile] })
        ) {
          shareBtn.classList.remove('hidden');
        }
      } catch {
        // ignore
      }
    } catch (err) {
      if (mySeq !== renderSeq) return;
      loadEl.textContent = translateText(`이미지 생성 실패: ${err instanceof Error ? err.message : String(err)}`, getSavedLang());
    }
  };

  backdrop.querySelector('#pr-nk-close')?.addEventListener('click', close);
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop) close();
  });
  backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      const m = b.dataset.nkMode as NanikiruViewMode;
      if (m) {
        activeMode = m;
        void renderPreview();
      }
    });
  });

  barScopeBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const sc = b.dataset.nkScope as NanikiruBarScope;
      if (!sc || sc === barScope) return;
      barScope = sc;
      void renderPreview();
    });
  });

  summaryStyleBtns.forEach((b) => {
    b.addEventListener('click', () => {
      const st = b.dataset.nkSummary as NanikiruSummaryStyle;
      if (!st || st === summaryStyle) return;
      summaryStyle = st;
      void renderPreview();
    });
  });

  backdrop.querySelectorAll<HTMLButtonElement>('[data-nk-model-id]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = b.dataset.nkModelId || '';
      if (!id) return;
      if (selectedIds.has(id)) {
        if (selectedIds.size <= 1) {
          showToast(nk4('최소 1개 모델은 선택되어 있어야 합니다.', '少なくとも1つのモデルを選択してください。', 'At least one model must be selected.', '請至少選擇 1 個模型。'));
          return;
        }
        selectedIds.delete(id);
      } else {
        selectedIds.add(id);
      }
      void renderPreview();
    });
  });

  hideNickEl?.addEventListener('change', () => {
    hideNicknames = Boolean(hideNickEl.checked);
    void renderPreview();
  });

  backdrop.querySelector('#pr-nk-copy-img')?.addEventListener('click', async () => {
    try {
      const { blob } = await ensureRendered(activeMode);
      const ok = await copyBlobToClipboard(blob);
      if (ok) {
        showToast(nk4('이미지를 클립보드에 복사했습니다! 본문에서 붙여넣기(Ctrl+V)하세요.', '画像をクリップボードにコピーしました！Ctrl+V で貼り付けられます。', 'Image copied to clipboard! Paste with Ctrl+V.', '已複製圖片至剪貼簿，可直接貼上 (Ctrl+V)。'));
      } else {
        showToast(nk4('이 환경에서는 이미지 클립보드 복사가 제한됩니다. [PNG 저장]을 이용해 주세요.', 'この環境ではクリップボードコピーが制限されています。[PNG 保存] をご利用ください。', 'Clipboard image copy is restricted here. Please use Save PNG instead.', '目前環境不支援直接複製圖片，請改用「儲存 PNG」。'));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : nk4('이미지 복사 실패', '画像のコピーに失敗しました', 'Failed to copy image', '複製圖片失敗'));
    }
  });

  backdrop.querySelector('#pr-nk-download')?.addEventListener('click', async () => {
    try {
      const { blob } = await ensureRendered(activeMode);
      triggerPngDownload(blob, fileNameForMode(activeMode));
      showToast(translateText(`${fileNameForMode(activeMode)} 저장됨`, getSavedLang()));
    } catch (err) {
      showToast(err instanceof Error ? err.message : nk4('이미지 저장 실패', '画像の保存に失敗しました', 'Failed to save image', '儲存圖片失敗'));
    }
  });

  shareBtn?.addEventListener('click', async () => {
    try {
      const { blob } = await ensureRendered(activeMode);
      const file = new File([blob], fileNameForMode(activeMode), { type: 'image/png' });
      await navigator.share({
        title: activeMode === 'quiz' ? nk4('나니키루', '何切る', 'What to Discard', '何切') : nk4('나니키루 결과', '何切る結果', 'AI Result', '何切結果'),
        files: [file],
      });
    } catch {
      // user cancelled
    }
  });

  void renderPreview();
}
