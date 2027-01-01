/**
 * Lightweight 0-dependency HTML5 2D Canvas 3D Perspective Mahjong Tabletop Renderer.
 *
 * Features:
 * - Right-handed screen perspective camera (+X right, +Y near, +Z up) with zero mirroring
 * - Full-bleed warm beige felt & close oak rim (no dark outer void)
 * - Direct `/portal/tiles/<code>.svg` + `HoloPortal.tiles.buildTileSvg` texture atlas cache
 * - Full 3D perspective-mapped offscreen center compass (반장전/동1국/도라5장/東·南·西·北/점수)
 * - Cel/cartoon outer-ink silhouette contour + soft low-contrast inner ceramic seams
 * - Smooth 60fps 3D opponent tedashi slide, curved 3D discard flight, and 3D Hora ripples + pillars
 */

import { getSavedLang, translateText } from '../ui/i18n.ts';

export interface Table3DPoint {
  x: number;
  y: number;
  z: number;
}

export interface ProjectedPoint {
  sx: number;
  sy: number;
  cz: number;
  scale: number;
}

export interface Table3DCamera {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  fovDeg: number;
  width: number;
  height: number;
}

export interface Table3DRiverTile {
  tile: string;
  tsumogiri?: boolean;
  riichi?: boolean;
  isLast?: boolean;
  isRonGlow?: boolean;
  isCallGlow?: boolean;
  isSameHi?: boolean;
  isDoraGlow?: boolean;
}

export interface Table3DMeld {
  type: 'chi' | 'pon' | 'daiminkan' | 'ankan' | 'kakan';
  tiles: string[];
  sideIdx?: number; // index of sideways tile (0=left, 1=mid, 2=right)
  kakanTile?: string;
}

export interface Table3DTedashiSlide {
  gapIdx: number;
  totalBefore: number;
  startedAt: number;
  durationMs: number;
}

export interface Table3DMeldSlam {
  kind: 'meld' | 'kakan' | 'kita';
  /** Target meld index (for kakan upgrade of an existing Pon block at meldIdx) */
  meldIdx?: number;
  startedAt: number;
  durationMs: number;
}

export interface Table3DSeatState {
  seat: number;
  /** 'bottom' = self, 'right' = shimocha, 'top' = toimen, 'left' = kamicha */
  dir: 'bottom' | 'right' | 'top' | 'left';
  wind: string;
  isDealer?: boolean;
  isActiveTurn?: boolean;
  score: number;
  scoreDiff?: number;
  riichi: boolean;
  river: Table3DRiverTile[];
  melds: Table3DMeld[];
  kitaCount: number;
  /** Number of concealed tiles for opponents (standing) */
  concealedCount: number;
  hasDrawn?: boolean;
  /** Optional tedashi gap index (0..concealedCount) */
  tedashiGapIdx?: number | null;
  /** Optional smooth 3D tedashi compaction slide after gap closes */
  tedashiSlide?: Table3DTedashiSlide | null;
  /** Optional visceral "탁!" slam drop animation on the newest meld or kita tile */
  meldSlam?: Table3DMeldSlam | null;
  /** Revealed face-up tiles (for Hora / Tenpai open hands) or face-down tiles (for Noten fold-down) */
  revealHand?: string[] | null;
  /** When true, tips the revealed hand face-down onto the tabletop (Noten on exhaustive draw) */
  revealFaceDown?: boolean;
  /** Winning tile dropped separately to the right of revealHand */
  revealWinTile?: string | null;
  revealIsTsumo?: boolean;
  /** Smooth hand-open / fold-down flip start timestamp (ms) */
  revealStartedAt?: number;
}

export interface Table3DFlightAnim {
  seatDir: 'bottom' | 'right' | 'top' | 'left';
  tile: string;
  isRiichi?: boolean;
  fromWorld: Table3DPoint;
  toWorld: Table3DPoint;
  startedAt: number;
  durationMs: number;
  riverIdx: number;
}

export interface Table3DHoraFx {
  kind: 'tsumo' | 'ron';
  worldOrigin: Table3DPoint;
  startedAt: number;
  durationMs: number;
}

export type TableMatThemeId = 'beige' | 'sky' | 'emerald' | 'navy' | 'charcoal' | 'sakura';
export type TileBackThemeId = 'amber' | 'jade' | 'cobalt' | 'crimson' | 'slate';

export interface TableMatPalette {
  id: TableMatThemeId;
  label: string;
  swatch: string;
  isDarkMat: boolean;
  woodTop: string;
  woodMid: string;
  woodBot: string;
  matCenter: string;
  matMid: string;
  matEdge: string;
  matBorder: string;
  diagLine: string;
}

export interface TileBackPalette {
  id: TileBackThemeId;
  label: string;
  swatch: string;
  light: string;
  mid: string;
  dark: string;
  deep: string;
  ridge: string;
  stroke: string;
}

export const TABLE_MAT_THEMES: Record<TableMatThemeId, TableMatPalette> = {
  beige: {
    id: 'beige',
    label: '베이지',
    swatch: '#e8dcc4',
    isDarkMat: false,
    woodTop: '#9c794e',
    woodMid: '#b69162',
    woodBot: '#8c6b42',
    matCenter: '#faf6ec',
    matMid: '#f0e6d3',
    matEdge: '#e1d3b9',
    matBorder: 'rgba(74, 52, 26, 0.52)',
    diagLine: 'rgba(156, 134, 100, 0.14)',
  },
  sky: {
    id: 'sky',
    label: '스카이',
    swatch: '#4296e8',
    isDarkMat: true,
    woodTop: '#dcd6cc',
    woodMid: '#ebe6de',
    woodBot: '#cbc4b8',
    matCenter: '#55a8f2',
    matMid: '#3d90e3',
    matEdge: '#2976cc',
    matBorder: 'rgba(20, 62, 122, 0.52)',
    diagLine: 'rgba(255, 255, 255, 0.13)',
  },
  emerald: {
    id: 'emerald',
    label: '그린',
    swatch: '#1f7a56',
    isDarkMat: true,
    woodTop: '#5c3c22',
    woodMid: '#734d2d',
    woodBot: '#4a2f19',
    matCenter: '#25875f',
    matMid: '#1d6f4e',
    matEdge: '#15543a',
    matBorder: 'rgba(12, 42, 28, 0.65)',
    diagLine: 'rgba(255, 255, 255, 0.07)',
  },
  navy: {
    id: 'navy',
    label: '네이비',
    swatch: '#234678',
    isDarkMat: true,
    woodTop: '#3e332c',
    woodMid: '#52443a',
    woodBot: '#2f2620',
    matCenter: '#295088',
    matMid: '#1e3e6d',
    matEdge: '#152d52',
    matBorder: 'rgba(10, 22, 44, 0.68)',
    diagLine: 'rgba(255, 255, 255, 0.07)',
  },
  charcoal: {
    id: 'charcoal',
    label: '차콜',
    swatch: '#3a414c',
    isDarkMat: true,
    woodTop: '#323134',
    woodMid: '#434247',
    woodBot: '#252427',
    matCenter: '#464f5c',
    matMid: '#373f4a',
    matEdge: '#292f38',
    matBorder: 'rgba(15, 18, 24, 0.72)',
    diagLine: 'rgba(255, 255, 255, 0.06)',
  },
  sakura: {
    id: 'sakura',
    label: '로즈',
    swatch: '#e8d5d0',
    isDarkMat: false,
    woodTop: '#87574c',
    woodMid: '#9e6a5e',
    woodBot: '#70443b',
    matCenter: '#fbf3f1',
    matMid: '#f0dfda',
    matEdge: '#e0c8c1',
    matBorder: 'rgba(92, 54, 48, 0.48)',
    diagLine: 'rgba(148, 96, 88, 0.12)',
  },
};

export const TILE_BACK_THEMES: Record<TileBackThemeId, TileBackPalette> = {
  amber: {
    id: 'amber',
    label: '황금',
    swatch: '#dda94e',
    light: '#ecc77c',
    mid: '#dda94e',
    dark: '#b37d26',
    deep: '#98671c',
    ridge: '#f1d392',
    stroke: '#8a5d17',
  },
  jade: {
    id: 'jade',
    label: '비취',
    swatch: '#2d8a64',
    light: '#45a87e',
    mid: '#2d8a64',
    dark: '#1d6648',
    deep: '#144d35',
    ridge: '#5cc296',
    stroke: '#144a34',
  },
  cobalt: {
    id: 'cobalt',
    label: '코발트',
    swatch: '#2e64b8',
    light: '#4d84d6',
    mid: '#2e64b8',
    dark: '#1e4688',
    deep: '#153469',
    ridge: '#699ee8',
    stroke: '#16356b',
  },
  crimson: {
    id: 'crimson',
    label: '진홍',
    swatch: '#b5343c',
    light: '#d15058',
    mid: '#b5343c',
    dark: '#882027',
    deep: '#69161b',
    ridge: '#e27077',
    stroke: '#6b171d',
  },
  slate: {
    id: 'slate',
    label: '슬레이트',
    swatch: '#4c5666',
    light: '#687487',
    mid: '#4c5666',
    dark: '#333b47',
    deep: '#232933',
    ridge: '#8390a3',
    stroke: '#222831',
  },
};

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function buildCustomMatPalette(hexColor: string): TableMatPalette {
  const rgb = parseHexRgb(hexColor);
  if (!rgb) return TABLE_MAT_THEMES.beige;
  const [r, g, b] = rgb;
  const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const isDarkMat = luma < 0.62;
  const mix = (t: number, tr: number, tg: number, tb: number) =>
    rgbToHex(r + (tr - r) * t, g + (tg - g) * t, b + (tb - b) * t);
  return {
    id: 'beige',
    label: '커스텀',
    swatch: rgbToHex(r, g, b),
    isDarkMat,
    woodTop: isDarkMat ? mix(0.45, 212, 206, 198) : mix(0.42, 118, 92, 62),
    woodMid: isDarkMat ? mix(0.55, 232, 226, 218) : mix(0.35, 146, 114, 78),
    woodBot: isDarkMat ? mix(0.4, 186, 178, 168) : mix(0.5, 96, 72, 48),
    matCenter: mix(0.16, 255, 255, 255),
    matMid: rgbToHex(r, g, b),
    matEdge: mix(0.24, 0, 0, 0),
    matBorder: isDarkMat ? 'rgba(12, 18, 30, 0.58)' : 'rgba(72, 54, 30, 0.48)',
    diagLine: isDarkMat ? 'rgba(255, 255, 255, 0.1)' : 'rgba(90, 74, 52, 0.12)',
  };
}

export function resolveMatTheme(id?: string, customHex?: string): TableMatPalette {
  if (customHex && parseHexRgb(customHex)) return buildCustomMatPalette(customHex);
  if (id && id in TABLE_MAT_THEMES) return TABLE_MAT_THEMES[id as TableMatThemeId];
  return TABLE_MAT_THEMES.beige;
}

export interface Table2DSurroundStyle {
  background: string;
  inner: string;
  swatch: string;
  outer: string;
  borderColor: string;
  isDarkSurround: boolean;
}

/**
 * Harmonious outer table surround backdrop (2D stage frame & 3D outer frame):
 * - In Auto mode (`customSurroundColor` empty), derives a calm, non-glaring surround
 *   from the active table mat color OR uploaded custom image dominant color,
 *   automatically adapted for Dark Mode vs Light Mode.
 * - In Manual mode (`customSurroundColor` valid `#rrggbb`), uses the chosen color
 *   with a soft vignette gradient.
 */
export function resolve2DTableSurround(opts: {
  matTheme?: string;
  customMatColor?: string;
  imageDominantColor?: string;
  darkTheme: boolean;
  customSurroundColor?: string;
}): Table2DSurroundStyle {
  const mixRgb = (
    a: [number, number, number],
    b: [number, number, number],
    t: number,
  ): string => rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);

  const manualRgb = opts.customSurroundColor ? parseHexRgb(opts.customSurroundColor) : null;
  if (manualRgb) {
    const luma = (0.299 * manualRgb[0] + 0.587 * manualRgb[1] + 0.114 * manualRgb[2]) / 255;
    const isDark = luma < 0.52;
    const inner = mixRgb(manualRgb, [255, 255, 255], isDark ? 0.08 : 0.1);
    const mid = rgbToHex(manualRgb[0], manualRgb[1], manualRgb[2]);
    const outer = mixRgb(manualRgb, isDark ? [6, 9, 15] : [36, 30, 22], isDark ? 0.22 : 0.14);
    return {
      background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
      inner,
      swatch: mid,
      outer,
      borderColor: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(54, 42, 26, 0.18)',
      isDarkSurround: isDark,
    };
  }

  const pal = resolveMatTheme(opts.matTheme, opts.customMatColor);
  const srcRgb =
    (opts.imageDominantColor ? parseHexRgb(opts.imageDominantColor) : null) ||
    parseHexRgb(pal.matMid) ||
    [240, 230, 211];
  const srcLuma = (0.299 * srcRgb[0] + 0.587 * srcRgb[1] + 0.114 * srcRgb[2]) / 255;

  if (opts.darkTheme) {
    // Normalize bright mats/images downward in luma so hue stays authentic without washing out dark mode
    const scale = srcLuma > 0.36 ? 0.36 / srcLuma : 1;
    const tinted: [number, number, number] = [srcRgb[0] * scale, srcRgb[1] * scale, srcRgb[2] * scale];
    const inner = mixRgb([22, 26, 35], tinted, 0.44);
    const mid = mixRgb([15, 19, 27], tinted, 0.36);
    const outer = mixRgb([10, 13, 19], tinted, 0.26);
    return {
      background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
      inner,
      swatch: mid,
      outer,
      borderColor: 'rgba(255, 255, 255, 0.13)',
      isDarkSurround: true,
    };
  }

  // Light Mode: soft gallery-mat tone harmonized to the felt/image hue
  const isSourceLight = srcLuma >= 0.62;
  const inner = isSourceLight
    ? mixRgb([238, 235, 228], srcRgb, 0.36)
    : mixRgb([238, 241, 246], srcRgb, 0.16);
  const mid = isSourceLight
    ? mixRgb([226, 220, 208], srcRgb, 0.42)
    : mixRgb([226, 232, 240], srcRgb, 0.21);
  const outer = isSourceLight
    ? mixRgb([212, 203, 187], srcRgb, 0.46)
    : mixRgb([213, 221, 232], srcRgb, 0.25);
  return {
    background: `radial-gradient(ellipse at 50% 44%, ${inner} 0%, ${mid} 60%, ${outer} 100%)`,
    inner,
    swatch: mid,
    outer,
    borderColor: 'rgba(58, 46, 30, 0.16)',
    isDarkSurround: false,
  };
}

export function buildCustomTileBackPalette(hexColor: string): TileBackPalette {
  const rgb = parseHexRgb(hexColor);
  if (!rgb) return TILE_BACK_THEMES.amber;
  const [r, g, b] = rgb;
  const mix = (t: number, tr: number, tg: number, tb: number) =>
    rgbToHex(r + (tr - r) * t, g + (tg - g) * t, b + (tb - b) * t);
  const mid = rgbToHex(r, g, b);
  return {
    id: 'amber',
    label: '커스텀',
    swatch: mid,
    light: mix(0.24, 255, 255, 255),
    mid,
    dark: mix(0.28, 0, 0, 0),
    deep: mix(0.44, 0, 0, 0),
    ridge: mix(0.34, 255, 255, 255),
    stroke: mix(0.5, 0, 0, 0),
  };
}

export function resolveTileBackTheme(id?: string, customHex?: string): TileBackPalette {
  if (customHex && parseHexRgb(customHex)) return buildCustomTileBackPalette(customHex);
  if (id && id in TILE_BACK_THEMES) return TILE_BACK_THEMES[id as TileBackThemeId];
  return TILE_BACK_THEMES.amber;
}

const customMatImgCache = new Map<string, HTMLCanvasElement>();
const customMatImgPending = new Set<string>();

function getCustomMatImageCanvas(src: string | undefined): HTMLCanvasElement | null {
  if (!src || typeof document === 'undefined') return null;
  const hit = customMatImgCache.get(src);
  if (hit) return hit;
  if (customMatImgPending.has(src)) return null;
  customMatImgPending.add(src);
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = 768;
    cv.height = 768;
    const g = cv.getContext('2d');
    if (g && img.naturalWidth > 0 && img.naturalHeight > 0) {
      // Center-crop cover into square felt texture
      const scale = Math.max(768 / img.naturalWidth, 768 / img.naturalHeight);
      const dw = img.naturalWidth * scale;
      const dh = img.naturalHeight * scale;
      g.drawImage(img, (768 - dw) / 2, (768 - dh) / 2, dw, dh);
    }
    customMatImgCache.set(src, cv);
    customMatImgPending.delete(src);
    notifyTexListeners();
  };
  img.onerror = () => {
    customMatImgPending.delete(src);
  };
  img.src = src;
  return null;
}

let activeTileBack: TileBackPalette = TILE_BACK_THEMES.amber;

export interface Table3DRiichiStickAnim {
  seatDir: 'bottom' | 'right' | 'top' | 'left';
  startedAt: number;
  durationMs: number;
}

export interface Table3DSnapshot {
  mode: '4p' | '3p';
  darkTheme: boolean;
  matTheme?: TableMatThemeId;
  customMatColor?: string;
  customMatImage?: string;
  customMatImageAvgColor?: string;
  customSurroundColor?: string;
  tileBackTheme?: TileBackThemeId;
  customTileBackColor?: string;
  matchLenLabel: string;
  roundLabel: string;
  remainingWall: number;
  honba: number;
  kyotaku: number;
  doraIndicators: string[];
  showScoreDiff: boolean;
  showTsumogiri: boolean;
  /** When true, highlights Dora & Red-5 tiles across 3D rivers, melds & kita */
  assistHighlight?: boolean;
  /** Optional normalized tile code (e.g. "5p") hovered in player's hand -> highlights matching river/meld tiles in 3D */
  highlightTileKind?: string | null;
  seats: Table3DSeatState[];
  flight?: Table3DFlightAnim | null;
  horaFx?: Table3DHoraFx | null;
  riichiStickAnim?: Table3DRiichiStickAnim | null;
  /** Impact shake start timestamp (ms) */
  impactShakeAt?: number;
}

export interface VisibleTileFaces {
  showRightFace: boolean;
  showLeftFace: boolean;
  showFrontFace: boolean;
  showBackFace: boolean;
}

// ============================================================================
// Pure 3D Camera Math, Visibility & Tedashi Slide Helpers (Unit-Tested!)
// ============================================================================

export function createDefaultCamera(width: number, height: number): Table3DCamera {
  return {
    eyeX: 0,
    eyeY: 525,
    eyeZ: 815,
    targetX: 0,
    targetY: 20,
    targetZ: 0,
    fovDeg: 42.5,
    width: Math.max(1, width),
    height: Math.max(1, height),
  };
}

interface CameraBasis {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  rx: number;
  ry: number;
  rz: number;
  ux: number;
  uy: number;
  uz: number;
  fx: number;
  fy: number;
  fz: number;
  focal: number;
  cx: number;
  cy: number;
}

function computeCameraBasis(cam: Table3DCamera): CameraBasis {
  const dx = cam.targetX - cam.eyeX;
  const dy = cam.targetY - cam.eyeY;
  const dz = cam.targetZ - cam.eyeZ;
  const fl = Math.hypot(dx, dy, dz) || 1;
  const fx = dx / fl;
  const fy = dy / fl;
  const fz = dz / fl;

  // World convention: +X right (Shimocha), +Y near (Self), -Y far (Toimen), +Z up.
  // Because forward points toward -Y (fy < 0), right = normalize(worldUp(0,0,1) x forward) = (-fy, fx, 0) -> (+1, 0, 0)!
  let rx = -fy;
  let ry = fx;
  let rz = 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;

  // camUp = forward x right -> (0, -0.65, +0.76) so +Z and -Y both project UPWARD!
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  const aspect = cam.width / Math.max(1, cam.height);
  // Mobile portrait (aspect < 0.85) pushes board upward (cy=0.365) and uses 0.87 full edge-to-edge width
  // while keeping my 1st meld cleanly inside the right edge, opening a clean lower band for hand + toolbar!
  const baseScale =
    aspect < 0.85
      ? cam.width * 0.87
      : aspect < 1.05
        ? cam.width * 0.94
        : Math.min(cam.height * 1.15, cam.width * 0.86);
  const focal = (baseScale * 0.5) / Math.tan((cam.fovDeg * Math.PI) / 360);

  return {
    eyeX: cam.eyeX,
    eyeY: cam.eyeY,
    eyeZ: cam.eyeZ,
    rx,
    ry,
    rz,
    ux,
    uy,
    uz,
    fx,
    fy,
    fz,
    focal,
    cx: cam.width * 0.5,
    cy: cam.height * (aspect < 0.85 ? 0.365 : 0.422),
  };
}

export function project3D(cam: Table3DCamera, p: Table3DPoint): ProjectedPoint {
  const b = computeCameraBasis(cam);
  return projectWithBasis(b, p.x, p.y, p.z);
}

export interface SelfHand3DLayout {
  hdW: number;
  offsetX: number;
  bottomOffsetPx: number;
  dockBottomPx: number;
  handWidth: number;
  handLeftX: number;
  handRightX: number;
  handTopY: number;
  meldLeftX: number;
  meldBottomY: number;
  overlapCleared: boolean;
}

/**
 * Computes exact, zero-overlap foreground self-hand sizing, horizontal offset, & portrait lift
 * in 3D mode across every aspect ratio (Desktop, FullHD, Ultrawide 21:9, Tablet, Mobile Landscape & Portrait):
 * - With 0 melds: strictly centered (`offsetX === 0`) with Mahjong-Soul proportions.
 * - With 1..4 melds: projects the actual 3D bottom-right melds through the same camera and
 *   smoothly shifts the smaller hand leftward (and gently caps tile width on narrow viewports)
 *   so the self hand NEVER covers the player's 1st..4th open melds!
 * - On Portrait (`aspect < 0.85`): scales hand width proportionally to screen width (both narrow phones
 *   and wide tablets like 1032x1376!), lifts the hand to hug the near edge of the 3D tabletop rail,
 *   and computes `dockBottomPx` on wide portraits so the side toolbars straddle the lower board edge.
 */
export function compute3DSelfHandLayout(
  stageW: number,
  stageH: number,
  meldCount: number,
  handTileCount?: number,
): SelfHand3DLayout {
  const w = Math.max(240, stageW);
  const h = Math.max(220, stageH);
  const mCnt = Math.max(0, Math.min(4, Math.floor(meldCount || 0)));
  const tiles = Math.max(2, Math.min(14, handTileCount ?? Math.max(2, 14 - mCnt * 3)));

  const aspect = w / h;
  const isPort = aspect < 0.85;
  const isShortLand = !isPort && h <= 560 && w > h;

  const cam = createDefaultCamera(w, h);
  const b = computeCameraBasis(cam);
  // Exact projected front edge of bottom 3rd river row (y=251, z=19) so mobile landscape hand
  // fills cleanly right up below the 3rd discard row without covering it!
  const row3FrontY = projectWithBasis(b, 0, 251, 19).sy;
  const railBotY = projectWithBasis(b, 0, 424, 0).sy;

  // Portrait (narrow phones 360-520px AND wide portrait tablets like 768x1024 / 1032x1376):
  // scale hand tiles proportionally to full viewport width instead of hard-capping at 38px!
  const portMargin = w <= 520 ? 6 : Math.min(48, Math.round(w * 0.035));
  const portZeroW = Math.floor((w - portMargin) / 14.12);
  const portCap = Math.min(82, Math.max(38, Math.round(portZeroW * 1.32)));

  const maxByH = isShortLand
    ? Math.max(32, Math.min(76, Math.floor((h - row3FrontY - 11) / 1.34)))
    : Math.max(26, Math.min(82, Math.floor(h * 0.112)));
  const maxByW = isPort
    ? Math.max(25, Math.min(portCap, Math.floor((w - portMargin) / (tiles + 0.08))))
    : isShortLand
      ? Math.floor((Math.min(w, 1280) - 16) / 14.12)
      : Math.floor((Math.min(w, 1260) - 44) / 14.6);
  let hdW = isPort ? maxByW : Math.max(24, Math.min(maxByH, maxByW));
  let offsetX = 0;

  const isFlush = isPort || isShortLand;
  const calcHandW = (tw: number) =>
    tiles * tw + Math.max(0, tiles - 1) * (isFlush ? -1 : 1.5) + (isFlush ? 5 : Math.max(4, tw * 0.22));
  const handTopPad = isShortLand ? 9 : 24;

  // On portrait viewports, hug right beneath the upward-shifted 3D table rail
  const calcPortraitLift = (tw: number): number => {
    if (!isPort) return 0;
    const handBlockH = tw * 1.36 + 20;
    const desiredBottom = Math.round(h - (railBotY + handBlockH + 8));
    return Math.max(54, Math.min(Math.round(h * 0.34), desiredBottom));
  };
  // Wide portrait (>520px, e.g. 768x1024 or 1032x1376): lift vertical left/right docks so they
  // rest cleanly across the lower game-board edge instead of floating down in the empty bottom margin.
  const dockBottomPx =
    isPort && w > 520 ? Math.max(180, Math.round(h - railBotY + Math.round(h * 0.045))) : 0;

  if (mCnt === 0) {
    const hw = calcHandW(hdW);
    const bottomOffsetPx = calcPortraitLift(hdW);
    const handTopY = h - bottomOffsetPx - (hdW * 1.34 + handTopPad);
    return {
      hdW,
      offsetX: 0,
      bottomOffsetPx,
      dockBottomPx,
      handWidth: hw,
      handLeftX: w * 0.5 - hw * 0.5,
      handRightX: w * 0.5 + hw * 0.5,
      handTopY,
      meldLeftX: w,
      meldBottomY: 0,
      overlapCleared: true,
    };
  }

  // Exact world footprint of bottom melds in drawMeldsForSeat (cursorRight=352, lyBase=297)
  const perMeldW = 114; // 1 sideways (44) + 2 upright (33) + gaps (2.2) = 112.2 (+ safety)
  const minLx = 352 - mCnt * perMeldW - (mCnt - 1) * 7;
  const maxLx = 352;
  const minLy = 297 - 22;
  const maxLy = 297 + 22;
  const corners = [
    projectWithBasis(b, minLx, minLy, 19),
    projectWithBasis(b, minLx, maxLy, 19),
    projectWithBasis(b, minLx, maxLy, 0),
    projectWithBasis(b, maxLx, maxLy, 0),
  ];
  const meldLeftX = Math.min(...corners.map((p) => p.sx));
  const meldBottomY = Math.max(...corners.map((p) => p.sy));

  let bottomOffsetPx = calcPortraitLift(hdW);
  let handTopY = h - bottomOffsetPx - (hdW * 1.34 + handTopPad);
  let hw = calcHandW(hdW);

  // Only avoid horizontally when the foreground hand vertically reaches into the meld's Y band
  if (handTopY < meldBottomY + 4) {
    const leftSafe = isShortLand ? 34 : (w <= 560 ? 44 : 74); // stays clear of left auto-dock toolbar
    const gap = isShortLand ? 8 : 12;
    const maxAvail = Math.max(96, meldLeftX - gap - leftSafe);
    if (hw > maxAvail) {
      hdW = Math.max(20, Math.floor(hdW * (maxAvail / hw)));
      hw = calcHandW(hdW);
      bottomOffsetPx = calcPortraitLift(hdW);
      handTopY = h - bottomOffsetPx - (hdW * 1.34 + handTopPad);
    }
    const centeredRight = w * 0.5 + hw * 0.5;
    if (centeredRight > meldLeftX - gap) {
      const neededShift = centeredRight - (meldLeftX - gap);
      const maxShift = Math.max(0, w * 0.5 - hw * 0.5 - leftSafe);
      offsetX = -Math.min(neededShift, maxShift);
    }
  }

  const handLeftX = w * 0.5 + offsetX - hw * 0.5;
  const handRightX = w * 0.5 + offsetX + hw * 0.5;
  const overlapCleared = handTopY >= meldBottomY + 2 || handRightX <= meldLeftX - 4;
  return {
    hdW,
    offsetX,
    bottomOffsetPx,
    dockBottomPx,
    handWidth: hw,
    handLeftX,
    handRightX,
    handTopY,
    meldLeftX,
    meldBottomY,
    overlapCleared,
  };
}

function projectWithBasis(b: CameraBasis, x: number, y: number, z: number): ProjectedPoint {
  const vx = x - b.eyeX;
  const vy = y - b.eyeY;
  const vz = z - b.eyeZ;
  const cx = vx * b.rx + vy * b.ry + vz * b.rz;
  const cy = vx * b.ux + vy * b.uy + vz * b.uz;
  const cz = Math.max(10, vx * b.fx + vy * b.fy + vz * b.fz);
  const scale = b.focal / cz;
  return {
    sx: b.cx + cx * scale,
    sy: b.cy - cy * scale,
    cz,
    scale,
  };
}

/**
 * Determine which vertical faces of a 3D box at `(centerX, centerY)` face the camera:
 * - Kamicha / left half (`centerX < -4`): RIGHT face (`+X`) faces the camera!
 * - Shimocha / right half (`centerX > +4`): LEFT face (`-X`) faces the camera!
 * - All table tiles (`centerY < eyeY`): FRONT face (`+Y`) faces the camera!
 */
export function getVisibleVerticalFaces(
  cam: Table3DCamera,
  centerX: number,
  centerY: number,
): VisibleTileFaces {
  const dx = cam.eyeX - centerX;
  const dy = cam.eyeY - centerY;
  return {
    showRightFace: dx > 4,
    showLeftFace: dx < -4,
    showFrontFace: dy > 4,
    showBackFace: dy < -4,
  };
}

/**
 * Compute smoothly interpolated local X position for concealed opponent tile `idx`
 * during a 3D tedashi compaction slide (moves strictly along the hand axis, zero Y wobble!).
 */
export function computeTedashiSlideLocalX(
  idx: number,
  count: number,
  leftAnchor: number,
  step: number,
  slide: Table3DTedashiSlide | null | undefined,
  nowMs: number,
): { lx: number; active: boolean } {
  const targetX = leftAnchor + idx * step;
  if (!slide) return { lx: targetX, active: false };
  const t = Math.max(0, Math.min(1, (nowMs - slide.startedAt) / Math.max(1, slide.durationMs)));
  if (t >= 1) return { lx: targetX, active: false };
  if (idx < slide.gapIdx) return { lx: targetX, active: true };
  // Tiles at idx >= gapIdx previously sat 1 slot further right; the last tile also had the +11 drawn gap!
  const prevSlot = idx + 1;
  const wasDrawn = idx === count - 1;
  const fromX = leftAnchor + prevSlot * step + (wasDrawn ? 11 : 0);
  const ease = 1 - Math.pow(1 - t, 3);
  return { lx: fromX + (targetX - fromX) * ease, active: true };
}

/**
 * Compute smooth 3D diagonal curved XYZ trajectory for meld / kakan 4th-tile / kita slam ("팍!").
 * Moves across ALL 3 axes (dLx, dLy, dZ) in seat-local space along a curved arc before snapping
 * cleanly onto (0, 0, 0) with a brief impact settle bounce.
 */
export function computeMeldSlamOffset3D(
  tRaw: number,
  kind: 'meld' | 'kakan' | 'kita',
): { dLx: number; dLy: number; dZ: number; impactProgress: number } {
  const t = Math.max(0, Math.min(1, tRaw));
  if (t >= 1) return { dLx: 0, dLy: 0, dZ: 0, impactProgress: 1 };
  const landAt = 0.64;
  if (t < landAt) {
    const p = t / landAt;
    const easeXY = 1 - Math.pow(1 - p, 2.35);
    const arcSin = Math.sin(Math.PI * p);
    const startX = kind === 'kakan' ? -74 : kind === 'kita' ? -68 : -92;
    const startY = kind === 'kakan' ? 38 : kind === 'kita' ? 52 : -48;
    const curveY = kind === 'meld' ? 18 : -14;
    const startZ = kind === 'kakan' ? 52 : kind === 'kita' ? 54 : 58;
    const arcZ = kind === 'kakan' ? 20 : 24;
    return {
      dLx: startX * (1 - easeXY),
      dLy: startY * (1 - easeXY) + curveY * arcSin,
      dZ: startZ * Math.pow(1 - p, 1.75) + arcZ * arcSin,
      impactProgress: 0,
    };
  }
  const sp = (t - landAt) / (1 - landAt);
  return {
    dLx: 0,
    dLy: 0,
    dZ: Math.sin(sp * Math.PI) * 3.5,
    impactProgress: sp,
  };
}

/**
 * Tsumo winning tile Z-axis vertical slam ("쾅!") with realistic 2-stage tabletop bounce:
 * - 0..145ms: accelerates straight down from z=+138 -> z=0
 * - 145..285ms: 1st crisp bounce (+18 -> 0)
 * - 285..365ms: 2nd micro-settle bounce (+5 -> 0)
 */
export function computeTsumoSlamZ(elapsedMs: number): { z: number; impacted: boolean } {
  const ms = Math.max(0, elapsedMs);
  const slamDur = 145;
  if (ms < slamDur) {
    const p = ms / slamDur;
    return { z: 138 * (1 - Math.pow(p, 2.4)), impacted: false };
  }
  const b1Dur = 140;
  if (ms < slamDur + b1Dur) {
    const p = (ms - slamDur) / b1Dur;
    return { z: Math.sin(p * Math.PI) * 18, impacted: true };
  }
  const b2Dur = 80;
  if (ms < slamDur + b1Dur + b2Dur) {
    const p = (ms - slamDur - b1Dur) / b2Dur;
    return { z: Math.sin(p * Math.PI) * 5, impacted: true };
  }
  return { z: 0, impacted: true };
}

/**
 * Strip the 2D card background & outer black border (`clip_0`) from `/portal/tiles/*.svg`
 * (and outer card `<rect>` from inline fallback SVGs), leaving pure transparent tile glyph
 * artwork so 3D ceramic tiles and 3D foreground hand tiles NEVER show a double border!
 */
export function stripTileSvgCardFrame(svgText: string): string {
  if (!svgText) return svgText;
  let out = svgText.replace(/<g\s+clip-path="url\(#clip_0\)"[^>]*>[\s\S]*?<\/g>/gi, '');
  // Tighten viewBox to clip_1 glyph bounds (eliminates ~15% dead outer card margin so tiles fill the full rectangle!)
  out = out.replace(/viewBox="0 0 44\.85 59\.772"/i, 'viewBox="3.1 4.1 38.65 51.55"');
  // Upgrade intrinsic SVG dimensions from 44.85pt x 59.772pt (~60x80px) to 240x320 with geometricPrecision
  // so high-DPR mobile & tablet hand tiles render silky-smooth without jagged SVG rasterization!
  out = out.replace(
    /\bwidth="44\.85pt"\s+height="59\.772pt"/i,
    'width="240" height="320" shape-rendering="geometricPrecision"',
  );
  // Also strip inline buildTileSvg outer card frame rects if used as fallback
  out = out.replace(/<rect\b[^>]*rx="4\.5"[^>]*\/?>/gi, '');
  out = out.replace(/<rect\b[^>]*stroke="#c9bda7"[^>]*\/?>/gi, '');
  if (!out.includes('xmlns=')) {
    out = out.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return out;
}

/** Deterministic Mahjong Painter's Order layer ranking (back-to-front). */
export const PAINTER_ORDER = [
  'table_mat',
  'center_compass',
  'top_hand_and_melds',
  'top_river',
  'side_rivers_far_to_near',
  'side_hands_and_melds_far_to_near',
  'bottom_river_and_kita',
  'bottom_3d_melds_and_reveal',
  'fx_and_flight',
] as const;

// ============================================================================
// Crisp SVG Tile Texture Atlas Cache (Loads directly from `/portal/tiles/<code>.svg`)
// ============================================================================

const ALL_TILE_CODES = [
  '1m', '2m', '3m', '4m', '5m', '0m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '0p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '0s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
];

const tileTexCache = new Map<string, HTMLCanvasElement>();
const borderlessUrlCache = new Map<string, string>();
const tileTexPending = new Set<string>();
const onTexLoadedListeners = new Set<() => void>();
let preloadStarted = false;

function normCode(tc: string): string {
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

function rasterizeTileImage(code: string, img: HTMLImageElement, cropInnerBorder = false): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = 224;
  cv.height = 296;
  const g = cv.getContext('2d');
  if (g) {
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    const bg = g.createLinearGradient(0, 0, 224, 296);
    bg.addColorStop(0, '#ffffff');
    bg.addColorStop(0.68, '#fcf9f1');
    bg.addColorStop(1, '#f0e8d8');
    g.fillStyle = bg;
    g.fillRect(0, 0, 224, 296);
    if (cropInnerBorder && img.naturalWidth > 0 && img.naturalHeight > 0) {
      // Crop strictly inside clip_1 (excluding the 2D SVG rounded-rect border)
      const sx = img.naturalWidth * 0.08;
      const sy = img.naturalHeight * 0.08;
      const sw = img.naturalWidth * 0.84;
      const sh = img.naturalHeight * 0.84;
      g.drawImage(img, sx, sy, sw, sh, 16, 16, 192, 264);
    } else {
      g.drawImage(img, 10, 10, 204, 276);
    }
  }
  tileTexCache.set(code, cv);
  return cv;
}

function rasterizeSvgText(code: string, rawSvg: string): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    try {
      const cleanSvg = stripTileSvgCardFrame(rawSvg);
      const blob = new Blob([cleanSvg], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      borderlessUrlCache.set(code, url);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        resolve(rasterizeTileImage(code, img, false));
      };
      img.onerror = () => {
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

function loadTileFromFallbackSvg(code: string): Promise<HTMLCanvasElement | null> {
  try {
    const hp = (window as unknown as { HoloPortal?: { tiles?: { buildTileSvg?: (c: string) => string } } })
      .HoloPortal;
    const svgText = hp?.tiles?.buildTileSvg?.(code);
    if (!svgText) return Promise.resolve(null);
    return rasterizeSvgText(code, svgText);
  } catch {
    return Promise.resolve(null);
  }
}

function notifyTexListeners(): void {
  for (const fn of onTexLoadedListeners) fn();
}

function getTileTexture(rawCode: string): HTMLCanvasElement | null {
  const code = normCode(rawCode);
  if (!code || code === 'back') return null;
  const hit = tileTexCache.get(code);
  if (hit) return hit;
  if (tileTexPending.has(code) || typeof document === 'undefined') return null;
  tileTexPending.add(code);

  const safeCode = code.replace(/[^a-zA-Z0-9]/g, '');
  const finish = () => {
    tileTexPending.delete(code);
    notifyTexListeners();
  };

  if (typeof fetch === 'function') {
    void fetch(`/portal/tiles/${safeCode}.svg`)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error('not ok'))))
      .then((svgText) => rasterizeSvgText(code, svgText))
      .then((cv) => {
        if (cv) {
          finish();
          return;
        }
        return loadTileFromFallbackSvg(code).then(() => finish());
      })
      .catch(() => {
        // Fallback: load SVG directly & crop inside clip_1 so border is still excluded
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          rasterizeTileImage(code, img, true);
          finish();
        };
        img.onerror = () => {
          void loadTileFromFallbackSvg(code).then(() => finish());
        };
        img.src = `/portal/tiles/${safeCode}.svg`;
      });
  } else {
    void loadTileFromFallbackSvg(code).then(() => finish());
  }
  return null;
}

/**
 * Returns a cached borderless SVG Blob URL (2D card frame stripped) for 3D foreground 2D hand tiles.
 * Triggers preload and invokes `onReady` once available if not yet cached.
 */
export function getBorderless3DTileUrl(rawCode: string, onReady?: () => void): string | null {
  const code = normCode(rawCode);
  if (!code || code === 'back') return null;
  const hit = borderlessUrlCache.get(code);
  if (hit) return hit;
  if (onReady) {
    const once = () => {
      if (borderlessUrlCache.has(code)) {
        onTexLoadedListeners.delete(once);
        onReady();
      }
    };
    onTexLoadedListeners.add(once);
  }
  getTileTexture(code);
  return null;
}

export function preloadAll3DTileTextures(): void {
  if (preloadStarted || typeof document === 'undefined') return;
  preloadStarted = true;
  for (const code of ALL_TILE_CODES) {
    getTileTexture(code);
  }
}

// ============================================================================
// Seat Coordinate Transform (Local Seat Frame -> World Frame)
// ============================================================================

function seatToWorld(
  dir: 'bottom' | 'right' | 'top' | 'left',
  lx: number,
  ly: number,
): { x: number; y: number } {
  if (dir === 'bottom') return { x: lx, y: ly };
  if (dir === 'top') return { x: -lx, y: -ly };
  if (dir === 'right') return { x: ly, y: -lx };
  // 'left' (kamicha)
  return { x: -ly, y: lx };
}

export function getRiverTileWorldPos(
  dir: 'bottom' | 'right' | 'top' | 'left',
  idx: number,
  hasPriorRiichi = false,
  isSelfRiichi = false,
): Table3DPoint {
  const row = Math.min(2, Math.floor(idx / 6));
  const col = idx < 18 ? idx % 6 : 6 + (idx - 18);
  const tileW = 35;
  const tileL = 47;
  const gapX = 1.6;
  const gapY = 2.0;
  const localW = isSelfRiichi ? tileL : tileW;
  const extraX = hasPriorRiichi ? 12 : 0;
  const baseY = dir === 'top' ? 114 : 106;
  const lx = -102 + col * (tileW + gapX) + extraX + localW * 0.5;
  const ly = baseY + row * (tileL + gapY) + tileL * 0.5;
  const w = seatToWorld(dir, lx, ly);
  return { x: w.x, y: w.y, z: 0 };
}

export function getHandSlotWorldPos(
  dir: 'bottom' | 'right' | 'top' | 'left',
  slotIdx: number,
  isDrawn = false,
): Table3DPoint {
  const step = 29.2;
  const leftAnchor = -242 + step * 0.5;
  const lx = leftAnchor + slotIdx * step + (isDrawn ? 14 : 0);
  const ly = dir === 'bottom' ? 280 : 296;
  const w = seatToWorld(dir, lx, ly);
  return { x: w.x, y: w.y, z: 0 };
}

// ============================================================================
// Textured Quad & Cel/Cartoon-Outlined 3D Tile Primitives
// ============================================================================

function drawPolyPath(ctx: CanvasRenderingContext2D, pts: ProjectedPoint[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].sx, pts[i].sy);
    else ctx.lineTo(pts[i].sx, pts[i].sy);
  }
  ctx.closePath();
}

function drawRoundedQuadPath(
  ctx: CanvasRenderingContext2D,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  roundFrac = 0.13,
): void {
  const pts = [p0, p1, p2, p3];
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const prev = pts[(i + 3) % 4];
    const curr = pts[i];
    const next = pts[(i + 1) % 4];
    const aX = curr.sx + (prev.sx - curr.sx) * roundFrac;
    const aY = curr.sy + (prev.sy - curr.sy) * roundFrac;
    const bX = curr.sx + (next.sx - curr.sx) * roundFrac;
    const bY = curr.sy + (next.sy - curr.sy) * roundFrac;
    if (i === 0) ctx.moveTo(aX, aY);
    else ctx.lineTo(aX, aY);
    ctx.quadraticCurveTo(curr.sx, curr.sy, bX, bY);
  }
  ctx.closePath();
}

/**
 * Fast single-pass affine tile face renderer (1 drawImage, 0 triangle clips!)
 * Uses the quad's averaged U/V basis with a 2% bleed clipped cleanly by the caller's
 * rounded-quad path — 8x faster than subdivided triangles with zero diagonal seams.
 */
function drawAffineTileFace(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  rotQuarter = 0,
): void {
  const q = [p0, p1, p2, p3];
  const r = ((rotQuarter % 4) + 4) % 4;
  const tl = q[r];
  const tr = q[(r + 1) % 4];
  const br = q[(r + 2) % 4];
  const bl = q[(r + 3) % 4];

  const sw = img.width || 1;
  const sh = img.height || 1;
  const cx = (tl.sx + tr.sx + br.sx + bl.sx) * 0.25;
  const cy = (tl.sy + tr.sy + br.sy + bl.sy) * 0.25;
  const ux = ((tr.sx - tl.sx) + (br.sx - bl.sx)) * 0.51;
  const uy = ((tr.sy - tl.sy) + (br.sy - bl.sy)) * 0.51;
  const vx = ((bl.sx - tl.sx) + (br.sx - tr.sx)) * 0.51;
  const vy = ((bl.sy - tl.sy) + (br.sy - tr.sy)) * 0.51;

  const m11 = ux / sw;
  const m12 = uy / sw;
  const m21 = vx / sh;
  const m22 = vy / sh;
  const dx = cx - 0.5 * (ux + vx);
  const dy = cy - 0.5 * (uy + vy);

  ctx.transform(m11, m12, m21, m22, dx, dy);
  ctx.drawImage(img, 0, 0);
}

/**
 * Draw an image/canvas onto an arbitrary convex screen quad (p0=TL, p1=TR, p2=BR, p3=BL)
 * using NxN subdivided affine triangles for true perspective warping.
 */
function drawTexturedQuad(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  p0: ProjectedPoint,
  p1: ProjectedPoint,
  p2: ProjectedPoint,
  p3: ProjectedPoint,
  rotQuarter = 0, // 0=normal, 1=90deg CW, 2=180deg, 3=270deg CW
  subdivs = 2,
): void {
  const q = [p0, p1, p2, p3];
  const r = ((rotQuarter % 4) + 4) % 4;
  const tl = q[r];
  const tr = q[(r + 1) % 4];
  const br = q[(r + 2) % 4];
  const bl = q[(r + 3) % 4];

  const sw = img.width;
  const sh = img.height;
  const N = subdivs;

  const bilerp = (u: number, v: number) => ({
    x:
      (1 - u) * (1 - v) * tl.sx +
      u * (1 - v) * tr.sx +
      u * v * br.sx +
      (1 - u) * v * bl.sx,
    y:
      (1 - u) * (1 - v) * tl.sy +
      u * (1 - v) * tr.sy +
      u * v * br.sy +
      (1 - u) * v * bl.sy,
  });

  const drawTri = (
    u0: number,
    v0: number,
    u1: number,
    v1: number,
    u2: number,
    v2: number,
  ) => {
    const a = bilerp(u0, v0);
    const b = bilerp(u1, v1);
    const c = bilerp(u2, v2);
    const sx0 = u0 * sw;
    const sy0 = v0 * sh;
    const sx1 = u1 * sw;
    const sy1 = v1 * sh;
    const sx2 = u2 * sw;
    const sy2 = v2 * sh;
    const denom = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0);
    if (Math.abs(denom) < 0.001) return;

    const m11 = ((b.x - a.x) * (sy2 - sy0) - (c.x - a.x) * (sy1 - sy0)) / denom;
    const m12 = ((b.y - a.y) * (sy2 - sy0) - (c.y - a.y) * (sy1 - sy0)) / denom;
    const m21 = ((c.x - a.x) * (sx1 - sx0) - (b.x - a.x) * (sx2 - sx0)) / denom;
    const m22 = ((c.y - a.y) * (sx1 - sx0) - (b.y - a.y) * (sx2 - sx0)) / denom;
    const dx = a.x - m11 * sx0 - m21 * sy0;
    const dy = a.y - m12 * sx0 - m22 * sy0;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.lineTo(c.x, c.y);
    ctx.closePath();
    ctx.clip();
    ctx.transform(m11, m12, m21, m22, dx, dy);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  };

  for (let iv = 0; iv < N; iv++) {
    const v0 = iv / N;
    const v1 = (iv + 1) / N;
    for (let iu = 0; iu < N; iu++) {
      const u0 = iu / N;
      const u1 = (iu + 1) / N;
      drawTri(u0, v0, u1, v0, u1, v1);
      drawTri(u0, v0, u1, v1, u0, v1);
    }
  }
}

/**
 * Draw a cel/cartoon-styled 3D laid-down ceramic mahjong tile:
 * - Crisp dark outer silhouette ink outline (`1.5px`)
 * - Subtle, low-contrast inner ceramic seams (`0.55px`)
 * - Crisp perspective-mapped SVG tile glyph
 */
function drawLaidTile3D(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  opts: {
    cx: number;
    cy: number;
    zBase: number;
    wx: number;
    wy: number;
    tz: number;
    tile: string;
    rotQuarter: number;
    isBack?: boolean;
    dimTsumogiri?: boolean;
    isDora?: boolean;
    highlight?: 'none' | 'last' | 'ron' | 'call' | 'same' | 'dora' | 'win';
    jitterDeg?: number;
  },
): void {
  const { cx, cy, zBase, wx, wy, tz, tile, rotQuarter, isBack, dimTsumogiri, isDora, highlight } = opts;
  const hx = wx * 0.5;
  const hy = wy * 0.5;
  const zMid = zBase + tz * 0.42;
  const zTop = zBase + tz;

  const ang = ((opts.jitterDeg || 0) * Math.PI) / 180;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const pt = (lx: number, ly: number, z: number) =>
    projectWithBasis(b, cx + lx * ca - ly * sa, cy + lx * sa + ly * ca, z);

  // 1. Grounded contact shadow on z = 0
  const shOff = zBase > 2 ? zBase * 0.16 : 3.2;
  const s0 = pt(-hx - 1.2, -hy - 0.8, 0);
  const s1 = pt(hx + 2.2, -hy - 0.8, 0);
  const s2 = pt(hx + 2.2, hy + shOff, 0);
  const s3 = pt(-hx - 1.2, hy + shOff, 0);
  drawRoundedQuadPath(ctx, s0, s1, s2, s3, 0.16);
  ctx.fillStyle = zBase > 2 ? 'rgba(28, 20, 10, 0.22)' : 'rgba(34, 24, 12, 0.26)';
  ctx.fill();

  const vis = getVisibleVerticalFaces(cam, cx, cy);

  const bTL = pt(-hx, -hy, zBase);
  const bTR = pt(hx, -hy, zBase);
  const bBR = pt(hx, hy, zBase);
  const bBL = pt(-hx, hy, zBase);

  const mTL = pt(-hx, -hy, zMid);
  const mTR = pt(hx, -hy, zMid);
  const mBR = pt(hx, hy, zMid);
  const mBL = pt(-hx, hy, zMid);

  const tTL = pt(-hx, -hy, zTop);
  const tTR = pt(hx, -hy, zTop);
  const tBR = pt(hx, hy, zTop);
  const tBL = pt(-hx, hy, zTop);

  const fillSideWall = (
    bb0: ProjectedPoint,
    bb1: ProjectedPoint,
    mm1: ProjectedPoint,
    mm0: ProjectedPoint,
    tt1: ProjectedPoint,
    tt0: ProjectedPoint,
    shade: number,
  ) => {
    const lowerCol = isBack
      ? (shade < 0.95 ? '#cfc2a8' : '#e1d6c0')
      : (shade < 0.95 ? activeTileBack.dark : activeTileBack.mid);
    const upperCol = isBack
      ? (shade < 0.95 ? activeTileBack.dark : activeTileBack.mid)
      : (dimTsumogiri
        ? (shade < 0.95 ? '#bec6d1' : '#cfd6e0')
        : (shade < 0.95 ? '#dcd0ba' : '#efe6d4'));

    drawPolyPath(ctx, [bb0, bb1, mm1, mm0]);
    ctx.fillStyle = lowerCol;
    ctx.fill();

    drawPolyPath(ctx, [mm0, mm1, tt1, tt0]);
    ctx.fillStyle = upperCol;
    ctx.fill();
  };

  // 2. Visible inner side thickness wall (+X for left half, -X for right half)
  if (vis.showRightFace) {
    fillSideWall(bTR, bBR, mBR, mTR, tBR, tTR, 0.88);
  } else if (vis.showLeftFace) {
    fillSideWall(bBL, bTL, mTL, mBL, tTL, tBL, 0.88);
  }

  // 3. Front thickness wall (+Y)
  if (vis.showFrontFace) {
    fillSideWall(bBL, bBR, mBR, mBL, tBR, tBL, 1.0);
  }

  // 4. Top face (ceramic surface + crisp single-pass affine tile glyph, or beveled tile back when face-down!)
  ctx.save();
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
  if (isBack) {
    ctx.fillStyle = activeTileBack.mid;
    ctx.fill();
    // Subtle raised-back top sheen & inner bevel so laid face-down (Noten/Ankan) tiles read unmistakably in 3D
    ctx.strokeStyle = activeTileBack.ridge;
    ctx.lineWidth = 1.05;
    ctx.stroke();
  } else {
    const tex = getTileTexture(tile);
    if (tex) {
      ctx.clip();
      ctx.save();
      drawAffineTileFace(ctx, tex, tTL, tTR, tBR, tBL, rotQuarter);
      ctx.restore();
      if (dimTsumogiri) {
        ctx.fillStyle = 'rgba(72, 86, 108, 0.28)';
        ctx.fill();
      }
    } else {
      ctx.fillStyle = dimTsumogiri ? '#d3dae4' : '#faf6ec';
      ctx.fill();
    }
  }
  ctx.restore();

  // 5. Subtle low-contrast inner top rim (keeps interior clean & non-noisy!)
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
  ctx.strokeStyle = 'rgba(128, 108, 78, 0.24)';
  ctx.lineWidth = 0.65;
  ctx.stroke();

  // 6. Cel/Cartoon Crisp Dark Outer Silhouette Contour around the entire 3D tile volume!
  const silhouette = vis.showRightFace
    ? [tTL, tTR, bTR, bBR, bBL, tBL]
    : vis.showLeftFace
      ? [tTL, tTR, tBR, bBR, bBL, bTL]
      : [tTL, tTR, tBR, bBR, bBL, tBL];
  ctx.save();
  drawPolyPath(ctx, silhouette);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.78)';
  ctx.lineWidth = 1.45;
  ctx.stroke();
  ctx.restore();

  // 7. Optional Dora highlight: luminous cel/cartoon glowing 3D outer contour (ZERO washout on tile glyph, 0% idle CPU!)
  const showDoraShimmer = Boolean(!isBack && (isDora || highlight === 'dora') && highlight !== 'same');
  if (showDoraShimmer) {
    ctx.save();
    drawPolyPath(ctx, silhouette);
    ctx.lineJoin = 'round';
    // Soft luminous outer aura around the entire 3D cel silhouette
    ctx.strokeStyle = 'rgba(253, 224, 71, 0.42)';
    ctx.lineWidth = 4.6;
    ctx.stroke();
    // Crisp glowing cel rim contour (bright warm gold-pearl)
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2.0;
    ctx.stroke();
    // Subtle inner bright rim on the top edge ONLY (keeps tile glyph 100% razor-sharp!)
    drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
    ctx.strokeStyle = 'rgba(255, 251, 214, 0.85)';
    ctx.lineWidth = 1.05;
    ctx.stroke();

    // Tiny crisp 4-point corner gleam at top-right rim (skip on tiny mobile portrait tiles so glyph stays 100% clear!)
    const projTopW = Math.hypot(tTR.sx - tTL.sx, tTR.sy - tTL.sy);
    if (projTopW >= 22) {
      const sx0 = tTR.sx - (tTR.sx - tTL.sx) * 0.14 + (tBR.sx - tTR.sx) * 0.14;
      const sy0 = tTR.sy - (tTR.sy - tTL.sy) * 0.14 + (tBR.sy - tTR.sy) * 0.14;
      const sr = Math.min(4.2, projTopW * 0.13);
      ctx.fillStyle = '#fffef0';
      ctx.beginPath();
      ctx.moveTo(sx0, sy0 - sr);
      ctx.quadraticCurveTo(sx0, sy0, sx0 + sr, sy0);
      ctx.quadraticCurveTo(sx0, sy0, sx0, sy0 + sr);
      ctx.quadraticCurveTo(sx0, sy0, sx0 - sr, sy0);
      ctx.quadraticCurveTo(sx0, sy0, sx0, sy0 - sr);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  if (highlight && highlight !== 'none' && highlight !== 'dora') {
    if (highlight === 'same') {
      // Tint the ENTIRE 3D tile volume (top face + front & side 3D walls!) in crisp sky-blue!
      ctx.save();
      drawPolyPath(ctx, silhouette);
      ctx.fillStyle = 'rgba(46, 148, 255, 0.30)';
      ctx.fill();
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 2.3;
      ctx.stroke();
      // Extra top-face bright sheen so the highlighted 3D block reads unmistakably at a glance
      drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
      ctx.fillStyle = 'rgba(125, 211, 252, 0.14)';
      ctx.fill();
      ctx.restore();
    } else {
      drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.13);
      if (highlight === 'ron') {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.8;
        ctx.stroke();
        ctx.fillStyle = 'rgba(239, 68, 68, 0.18)';
        ctx.fill();
      } else if (highlight === 'win') {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.6;
        ctx.stroke();
      } else if (highlight === 'call') {
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      } else if (highlight === 'last') {
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.88)';
        ctx.lineWidth = 2.1;
        ctx.stroke();
      }
    }
  }
}

/**
 * Draw a cel/cartoon-styled standing concealed opponent 3D tile:
 * - Kamicha (left, x < 0): camera sees RIGHT inner golden-amber face (+X) + 2-tone top ridge
 * - Shimocha (right, x > 0): camera sees LEFT inner golden-amber face (-X) + 2-tone top ridge
 * - Toimen (top, y < 0): camera sees FRONT golden-amber face (+Y) + 2-tone top ridge
 * - Crisp dark outer silhouette contour, subtle inner split lines!
 */
function drawStandingOpponentTile3D(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  dir: 'top' | 'left' | 'right',
  cx: number,
  cy: number,
  heightScale = 1,
): void {
  const tileW = 28.2;
  const tileD = 20;
  const tileH = Math.max(16, 42 * heightScale);

  const wx = dir === 'top' ? tileW : tileD;
  const wy = dir === 'top' ? tileD : tileW;
  const hx = wx * 0.5;
  const hy = wy * 0.5;

  const pt = (lx: number, ly: number, z: number) => projectWithBasis(b, cx + lx, cy + ly, z);

  // 1. Grounded contact shadow
  drawRoundedQuadPath(
    ctx,
    pt(-hx - 1.5, -hy - 1, 0),
    pt(hx + 1.5, -hy - 1, 0),
    pt(hx + 1.5, hy + 4.5, 0),
    pt(-hx - 1.5, hy + 4.5, 0),
    0.16,
  );
  ctx.fillStyle = 'rgba(30, 20, 10, 0.26)';
  ctx.fill();

  const bTL = pt(-hx, -hy, 0);
  const bTR = pt(hx, -hy, 0);
  const bBR = pt(hx, hy, 0);
  const bBL = pt(-hx, hy, 0);
  const tTL = pt(-hx, -hy, tileH);
  const tTR = pt(hx, -hy, tileH);
  const tBR = pt(hx, hy, tileH);
  const tBL = pt(-hx, hy, tileH);

  const vis = getVisibleVerticalFaces(cam, cx, cy);

  if (dir === 'top') {
    const bML = pt(-hx, 0, 0);
    const bMR = pt(hx, 0, 0);
    const tML = pt(-hx, 0, tileH);
    const tMR = pt(hx, 0, tileH);

    if (vis.showRightFace) {
      drawPolyPath(ctx, [bTR, bMR, tMR, tTR]);
      ctx.fillStyle = '#e0d5bf';
      ctx.fill();
      drawPolyPath(ctx, [bMR, bBR, tBR, tMR]);
      ctx.fillStyle = activeTileBack.dark;
      ctx.fill();
    } else if (vis.showLeftFace) {
      drawPolyPath(ctx, [bML, bTL, tTL, tML]);
      ctx.fillStyle = '#e0d5bf';
      ctx.fill();
      drawPolyPath(ctx, [bBL, bML, tML, tBL]);
      ctx.fillStyle = activeTileBack.dark;
      ctx.fill();
    }

    // Front (+Y) themed tile back wall
    drawPolyPath(ctx, [bBL, bBR, tBR, tBL]);
    const fg = ctx.createLinearGradient(tBL.sx, tBL.sy, bBL.sx, bBL.sy);
    fg.addColorStop(0, activeTileBack.light);
    fg.addColorStop(0.28, activeTileBack.mid);
    fg.addColorStop(1, activeTileBack.dark);
    ctx.fillStyle = fg;
    ctx.fill();

    // Top ridge (+Z): rear white-ivory + front themed lip
    drawPolyPath(ctx, [tTL, tTR, tMR, tML]);
    ctx.fillStyle = '#fbf7ec';
    ctx.fill();
    drawPolyPath(ctx, [tML, tMR, tBR, tBL]);
    ctx.fillStyle = activeTileBack.ridge;
    ctx.fill();

    // Subtle inner top seam
    drawPolyPath(ctx, [tTL, tTR, tBR, tBL]);
    ctx.strokeStyle = 'rgba(128, 102, 58, 0.24)';
    ctx.lineWidth = 0.6;
    ctx.stroke();

    // Cel/cartoon outer dark-ink silhouette
    const sil = vis.showRightFace
      ? [tTL, tTR, bTR, bBR, bBL, tBL]
      : vis.showLeftFace
        ? [tTL, tTR, tBR, bBR, bBL, bTL]
        : [tTL, tTR, tBR, bBR, bBL, tBL];
    ctx.save();
    drawPolyPath(ctx, sil);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(26, 20, 14, 0.78)';
    ctx.lineWidth = 1.45;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Kamicha (left, x < 0 -> +X right inner face) / Shimocha (right, x > 0 -> -X left inner face)
  const isLeftSeat = dir === 'left';
  const bMT = pt(0, -hy, 0);
  const bMB = pt(0, hy, 0);
  const tMT = pt(0, -hy, tileH);
  const tMB = pt(0, hy, tileH);

  // Inner camera-facing themed back wall
  if (isLeftSeat) {
    drawPolyPath(ctx, [bTR, bBR, tBR, tTR]);
    const g = ctx.createLinearGradient(tTR.sx, tTR.sy, bTR.sx, bTR.sy);
    g.addColorStop(0, activeTileBack.light);
    g.addColorStop(0.32, activeTileBack.mid);
    g.addColorStop(1, activeTileBack.dark);
    ctx.fillStyle = g;
    ctx.fill();
  } else {
    drawPolyPath(ctx, [bBL, bTL, tTL, tBL]);
    const g = ctx.createLinearGradient(tTL.sx, tTL.sy, bTL.sx, bTL.sy);
    g.addColorStop(0, activeTileBack.light);
    g.addColorStop(0.32, activeTileBack.mid);
    g.addColorStop(1, activeTileBack.dark);
    ctx.fillStyle = g;
    ctx.fill();
  }

  // Front (+Y) end-cap (2-tone split ivory + themed back)
  if (isLeftSeat) {
    drawPolyPath(ctx, [bBL, bMB, tMB, tBL]);
    ctx.fillStyle = '#ebe2cd';
    ctx.fill();
    drawPolyPath(ctx, [bMB, bBR, tBR, tMB]);
    ctx.fillStyle = activeTileBack.dark;
    ctx.fill();
  } else {
    drawPolyPath(ctx, [bBL, bMB, tMB, tBL]);
    ctx.fillStyle = activeTileBack.dark;
    ctx.fill();
    drawPolyPath(ctx, [bMB, bBR, tBR, tMB]);
    ctx.fillStyle = '#ebe2cd';
    ctx.fill();
  }

  // Top ridge (+Z): 2-tone split (ivory outer half + themed inner half)
  if (isLeftSeat) {
    drawPolyPath(ctx, [tTL, tMT, tMB, tBL]);
    ctx.fillStyle = '#fbf7ec';
    ctx.fill();
    drawPolyPath(ctx, [tMT, tTR, tBR, tMB]);
    ctx.fillStyle = activeTileBack.ridge;
    ctx.fill();
  } else {
    drawPolyPath(ctx, [tTL, tMT, tMB, tBL]);
    ctx.fillStyle = activeTileBack.ridge;
    ctx.fill();
    drawPolyPath(ctx, [tMT, tTR, tBR, tMB]);
    ctx.fillStyle = '#fbf7ec';
    ctx.fill();
  }

  // Subtle inner edge
  drawPolyPath(ctx, [tTL, tTR, tBR, tBL]);
  ctx.strokeStyle = 'rgba(128, 102, 58, 0.24)';
  ctx.lineWidth = 0.6;
  ctx.stroke();

  // Crisp cel/cartoon dark outer silhouette!
  const sil = isLeftSeat
    ? [tTL, tTR, bTR, bBR, bBL, tBL]
    : [tTL, tTR, tBR, bBR, bBL, bTL];
  ctx.save();
  drawPolyPath(ctx, sil);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(26, 20, 14, 0.78)';
  ctx.lineWidth = 1.45;
  ctx.stroke();
  ctx.restore();
}

/**
 * Clean, 100% RIGID (zero rubber stretching!) tile open-reveal:
 * - Opponents briefly show their rigid standing tile before crisply laying flat at full 100% dimensions
 *   with a quick tactile settle drop (zBase: 8 -> 0), staggered slightly left-to-right like real mahjong!
 * - Self tiles lay flat at full rigid 100% dimensions immediately with a crisp settle drop!
 */
function drawTippingRevealTile3D(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  dir: 'bottom' | 'right' | 'top' | 'left',
  cx: number,
  cy: number,
  tile: string,
  progress: number,
  isWinHighlight = false,
  faceDown = false,
): void {
  const p = Math.max(0, Math.min(1, progress));
  const rotQ = dir === 'bottom' ? 0 : dir === 'right' ? 3 : dir === 'top' ? 2 : 1;
  const isVert = dir === 'bottom' || dir === 'top';

  // Rigid standing -> rigid laid snap (ZERO rubber stretching of wx/wy!)
  if (dir !== 'bottom' && p < 0.24) {
    drawStandingOpponentTile3D(ctx, cam, b, dir, cx, cy, 1);
    return;
  }

  const settleP = dir === 'bottom' ? Math.min(1, p / 0.45) : Math.min(1, (p - 0.24) / 0.36);
  const ease = 1 - Math.pow(1 - settleP, 2.4);
  drawLaidTile3D(ctx, cam, b, {
    cx,
    cy,
    zBase: (1 - ease) * (faceDown ? 10 : 9),
    wx: isVert ? 28.2 : 39.5,
    wy: isVert ? 39.5 : 28.2,
    tz: 18,
    tile: faceDown ? 'back' : tile,
    rotQuarter: rotQ,
    isBack: faceDown || tile === 'back',
    highlight: !faceDown && isWinHighlight ? 'win' : 'none',
  });
}

// ============================================================================
// Offscreen Perspective-Mapped High-Contrast 512x512 Center Compass Console
// (Warm Champagne Outer Rim + Dark Obsidian Screen + Big Crisp Typography!)
// ============================================================================

function renderCenterConsoleTexture(snap: Table3DSnapshot): HTMLCanvasElement {
  const S = 512;
  const TEX_SCALE = 2; // 1024x1024 supersampled center console texture for razor-sharp angled typography on mobile & desktop
  const cv = document.createElement('canvas');
  cv.width = S * TEX_SCALE;
  cv.height = S * TEX_SCALE;
  const g = cv.getContext('2d');
  if (!g) return cv;
  g.scale(TEX_SCALE, TEX_SCALE);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';

  const tb = resolveTileBackTheme(snap.tileBackTheme);
  const lang = getSavedLang();
  const tr = (s: string) => translateText(s, lang);
  const windShort = (w: string) => {
    if (lang === 'en') {
      const m: Record<string, string> = { 동: 'E', 남: 'S', 서: 'W', 북: 'N', 東: 'E', 南: 'S', 西: 'W', 北: 'N' };
      return m[w] || w;
    }
    if (lang === 'ja' || lang === 'zh-tw') {
      const m: Record<string, string> = { 동: '東', 남: '南', 서: '西', 북: '北' };
      return m[w] || w;
    }
    return w;
  };

  // 1) Warm brushed champagne/beige outer bezel (harmonizes with every mat theme!)
  const rimGrad = g.createLinearGradient(0, 0, 0, S);
  rimGrad.addColorStop(0, '#f3ebdc');
  rimGrad.addColorStop(0.5, '#e2d6c0');
  rimGrad.addColorStop(1, '#cbbca2');
  g.fillStyle = rimGrad;
  g.beginPath();
  g.roundRect(2, 2, S - 4, S - 4, 28);
  g.fill();

  // 2) Sleek high-contrast dark obsidian inner display screen (razor-sharp legibility at 40deg tilt!)
  const pad = 16;
  const scrGrad = g.createLinearGradient(0, pad, 0, S - pad);
  scrGrad.addColorStop(0, '#262422');
  scrGrad.addColorStop(0.55, '#191817');
  scrGrad.addColorStop(1, '#121110');
  g.fillStyle = scrGrad;
  g.beginPath();
  g.roundRect(pad, pad, S - pad * 2, S - pad * 2, 20);
  g.fill();
  g.strokeStyle = 'rgba(255, 245, 224, 0.22)';
  g.lineWidth = 2.5;
  g.stroke();

  // (Inner square divider frame & recessed Riichi grooves are drawn as exact 3D vector
  // geometry in drawCenterConsole3D so straight lines have ZERO affine-grid distortion!)

  // 3) Round-type tag (반장전 / 동풍전 / 일국전)
  const matchLenDisp = tr(snap.matchLenLabel);
  g.save();
  g.font = '800 26px Pretendard, "Noto Sans KR", sans-serif';
  const tagW = g.measureText(matchLenDisp).width + 26;
  const tagH = 34;
  g.fillStyle = 'rgba(255, 250, 238, 0.14)';
  g.strokeStyle = 'rgba(253, 224, 71, 0.45)';
  g.lineWidth = 2;
  g.beginPath();
  g.roundRect(S / 2 - tagW / 2, 108, tagW, tagH, 9);
  g.fill();
  g.stroke();
  g.fillStyle = '#fef3c7';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(matchLenDisp, S / 2, 108 + tagH / 2 + 1);
  g.restore();

  // 4) 5 Unclipped Dora Indicator Tiles (Backs match the active tileBackTheme 100%!)
  const dW = 46;
  const dH = 61;
  const dGap = 5;
  const dRowW = 5 * dW + 4 * dGap;
  const dStartX = (S - dRowW) / 2;
  const dY = 152;
  for (let i = 0; i < 5; i++) {
    const code = i < snap.doraIndicators.length ? snap.doraIndicators[i] : 'back';
    const x = dStartX + i * (dW + dGap);
    g.save();
    g.beginPath();
    g.roundRect(x, dY, dW, dH, 7);
    if (code === 'back') {
      const dg = g.createLinearGradient(x, dY, x, dY + dH);
      dg.addColorStop(0, tb.light);
      dg.addColorStop(0.55, tb.mid);
      dg.addColorStop(1, tb.dark);
      g.fillStyle = dg;
      g.fill();
      g.strokeStyle = tb.stroke;
      g.lineWidth = 2.2;
      g.stroke();
    } else {
      g.fillStyle = '#fffef9';
      g.fill();
      const tex = getTileTexture(code);
      if (tex) {
        g.clip();
        g.drawImage(tex, x, dY, dW, dH);
      }
      g.restore();
      g.save();
      g.beginPath();
      g.roundRect(x, dY, dW, dH, 7);
      g.strokeStyle = 'rgba(255, 255, 255, 0.35)';
      g.lineWidth = 1.8;
      g.stroke();
    }
    g.restore();
  }

  // 5) Big Bold Round Name & Remaining Wall
  g.save();
  g.fillStyle = '#ffffff';
  g.font = '900 58px Pretendard, "Noto Sans KR", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(tr(snap.roundLabel), S / 2, 256);

  g.fillStyle = '#fde68a';
  g.font = '800 32px Pretendard, "Noto Sans KR", sans-serif';
  g.fillText(tr(`남은 패 ${snap.remainingWall}장`), S / 2, 308);
  g.restore();

  // 6) Crisp Honba & Riichi Tenbo Sticks
  const drawTenbo2D = (cx: number, isRiichi: boolean, count: number) => {
    const sw = 60;
    const sh = 22;
    const x = cx - sw / 2 - 24;
    const y = 356 - sh / 2;
    g.save();
    g.fillStyle = '#fffef9';
    g.strokeStyle = 'rgba(180, 166, 140, 0.85)';
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(x, y, sw, sh, sh / 2);
    g.fill();
    g.stroke();
    if (isRiichi) {
      g.fillStyle = '#dc2626';
      g.beginPath();
      g.arc(x + sw / 2, y + sh / 2, 5.5, 0, Math.PI * 2);
      g.fill();
    } else {
      g.fillStyle = '#0f172a';
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < 4; c++) {
          g.beginPath();
          g.arc(x + 13 + c * 11.2, y + 7.5 + r * 7.2, 2.5, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
    g.fillStyle = count > 0 ? (isRiichi ? '#fca5a5' : '#ffffff') : '#94a3b8';
    g.font = '800 30px Pretendard, "Noto Sans KR", sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(`×${count}`, x + sw + 8, 357);
    g.restore();
  };
  drawTenbo2D(S / 2 - 60, false, snap.honba);
  drawTenbo2D(S / 2 + 72, true, snap.kyotaku);

  // 7) 4 Seat Wind Badges + Big Tabular Scores + Dedicated Recessed 3D Riichi Stick Groove ABOVE score!
  for (const s of snap.seats) {
    const rot =
      s.dir === 'bottom' ? 0 : s.dir === 'right' ? -Math.PI / 2 : s.dir === 'top' ? Math.PI : Math.PI / 2;
    g.save();
    g.translate(S / 2, S / 2);
    g.rotate(rot);

    // (Recessed 3D Riichi stick groove is drawn directly in 3D world space in drawCenterConsole3D!)

    // Active turn golden LED indicator bar along edge
    if (s.isActiveTurn) {
      g.fillStyle = '#fbbf24';
      g.beginPath();
      g.roundRect(-142, S / 2 - 19, 284, 8, 4);
      g.fill();
    }

    // Wind badge pill
    const wy = S / 2 - 44;
    g.fillStyle = s.isDealer ? 'rgba(239, 68, 68, 0.34)' : 'rgba(255, 255, 255, 0.12)';
    g.strokeStyle = s.isDealer ? '#f87171' : 'rgba(255, 255, 255, 0.34)';
    g.lineWidth = 2.2;
    g.beginPath();
    g.roundRect(-118, wy - 19, 44, 38, 9);
    g.fill();
    g.stroke();

    g.fillStyle = s.isDealer ? '#fecaca' : '#f1f5f9';
    g.font = '900 29px Pretendard, "Noto Sans KR", sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(windShort(s.wind), -96, wy + 1);

    // Score (or diff)
    const isDiff = snap.showScoreDiff && s.dir !== 'bottom' && typeof s.scoreDiff === 'number';
    const scoreTxt = isDiff
      ? (s.scoreDiff! > 0 ? `+${s.scoreDiff!.toLocaleString()}` : s.scoreDiff!.toLocaleString())
      : s.score.toLocaleString();
    g.fillStyle = isDiff
      ? (s.scoreDiff! > 0 ? '#4ade80' : s.scoreDiff! < 0 ? '#f87171' : '#cbd5e1')
      : '#ffffff';
    g.font = '900 39px Pretendard, "Noto Sans KR", sans-serif';
    g.textAlign = 'left';
    g.fillText(scoreTxt, -62, wy + 1);
    g.restore();
  }

  return cv;
}

function drawCenterConsole3D(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  snap: Table3DSnapshot,
  consoleTex: HTMLCanvasElement,
  nowMs: number,
): void {
  const half = 100;
  const zTop = 7;
  const pt = (x: number, y: number, z: number) => projectWithBasis(b, x, y, z);

  // Soft grounded shadow
  drawRoundedQuadPath(
    ctx,
    pt(-half - 5, -half - 4, 0),
    pt(half + 5, -half - 4, 0),
    pt(half + 5, half + 8, 0),
    pt(-half - 5, half + 8, 0),
    0.1,
  );
  ctx.fillStyle = 'rgba(38, 28, 14, 0.25)';
  ctx.fill();

  // Raised front bevel rim (+Y)
  const bBL = pt(-half, half, 0);
  const bBR = pt(half, half, 0);
  const tTL = pt(-half, -half, zTop);
  const tTR = pt(half, -half, zTop);
  const tBR = pt(half, half, zTop);
  const tBL = pt(-half, half, zTop);
  drawPolyPath(ctx, [bBL, bBR, tBR, tBL]);
  ctx.fillStyle = '#9c8668';
  ctx.fill();

  // Crisp 6x6 perspective-mapped console top surface (smooth anti-aliased text/dora with zero seam shimmer)
  ctx.save();
  drawRoundedQuadPath(ctx, tTL, tTR, tBR, tBL, 0.08);
  ctx.clip();
  drawTexturedQuad(ctx, consoleTex, tTL, tTR, tBR, tBL, 0, 6);
  ctx.restore();

  // Crisp 3D vector inner square frame (drawn directly in world space -> laser-straight, zero warp!)
  const inH = 61.5;
  drawRoundedQuadPath(
    ctx,
    pt(-inH, -inH, zTop),
    pt(inH, -inH, zTop),
    pt(inH, inH, zTop),
    pt(-inH, inH, zTop),
    0.06,
  );
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
  ctx.lineWidth = 1.1;
  ctx.stroke();

  // Crisp cel outer outline around console
  drawPolyPath(ctx, [tTL, tTR, tBR, bBR, bBL, tBL]);
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(36, 28, 18, 0.72)';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Helper: exact world-space straight capsule (parallel sides + true semicircular end-caps)
  const drawWorldCapsule = (
    stickPtFn: (dx: number, dy: number, z: number) => ProjectedPoint,
    halfBody: number,
    rad: number,
    z: number,
    offY = 0,
  ) => {
    const segs = 8;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const a = -Math.PI / 2 + (Math.PI * i) / segs;
      const p = stickPtFn(halfBody + Math.cos(a) * rad, offY + Math.sin(a) * rad, z);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    for (let i = 0; i <= segs; i++) {
      const a = Math.PI / 2 + (Math.PI * i) / segs;
      const p = stickPtFn(-halfBody + Math.cos(a) * rad, offY + Math.sin(a) * rad, z);
      ctx.lineTo(p.sx, p.sy);
    }
    ctx.closePath();
  };

  // Helper: exact world-space circle projected onto the 3D plane (authentic perspective foreshortening!)
  const drawWorldDisc = (
    stickPtFn: (dx: number, dy: number, z: number) => ProjectedPoint,
    rad: number,
    z: number,
  ) => {
    const segs = 14;
    ctx.beginPath();
    for (let i = 0; i <= segs; i++) {
      const a = (Math.PI * 2 * i) / segs;
      const p = stickPtFn(Math.cos(a) * rad, Math.sin(a) * rad, z);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.closePath();
  };

  // 1) Draw exact 3D vector recessed Riichi stick grooves for EVERY seat (concave trough look, zero warp!)
  const restLy = 67.6;
  for (const s of snap.seats) {
    const groovePt = (dx: number, dy: number, z: number) => {
      const w = seatToWorld(s.dir, dx, restLy + dy);
      return pt(w.x, w.y, z);
    };
    const gTop = groovePt(0, -4.6, zTop);
    const gBot = groovePt(0, 4.6, zTop);
    const gGrad = ctx.createLinearGradient(gTop.sx, gTop.sy, gBot.sx, gBot.sy);
    gGrad.addColorStop(0, '#040406');
    gGrad.addColorStop(0.38, '#0c0c0f');
    gGrad.addColorStop(1, '#1a191c');

    // Deep recessed groove trough
    drawWorldCapsule(groovePt, 32.2, 4.5, zTop, 0);
    ctx.fillStyle = gGrad;
    ctx.fill();

    // Subtle lower bevel catch-light + faint inner rim (sells real carved depth!)
    ctx.strokeStyle = s.riichi ? 'rgba(251, 191, 36, 0.32)' : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.05;
    ctx.stroke();

    // Dark recessed inner back-wall shadow crescent inside the groove
    drawWorldCapsule(groovePt, 31.6, 3.8, zTop, -0.35);
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  // 2) Draw solid molded glossy ivory capsule Riichi sticks seated FLUSH inside the recessed groove!
  const stickAnim = snap.riichiStickAnim;
  for (const s of snap.seats) {
    if (!s.riichi) continue;
    // Flush inside groove (zTop + 0.04) -> ZERO parallax floating offset!
    const restZ = zTop + 0.04;
    let cx = 0;
    let cy = restLy;
    let cz = restZ;
    let spinRad = 0;
    if (stickAnim && stickAnim.seatDir === s.dir) {
      const t = Math.max(0, Math.min(1, (nowMs - stickAnim.startedAt) / Math.max(1, stickAnim.durationMs)));
      if (t < 1) {
        const landAt = 0.78;
        if (t < landAt) {
          const p = t / landAt;
          const ease = 1 - Math.pow(1 - p, 2.3);
          cx = 116 * (1 - ease);
          cy = restLy + 172 * (1 - ease);
          cz = restZ + 42 * (1 - p) + 32 * Math.sin(Math.PI * p);
          spinRad = (1 - ease) * 0.34;
        } else {
          const sp = (t - landAt) / (1 - landAt);
          cz = restZ + Math.sin(sp * Math.PI) * 2.4;
        }
      }
    }
    const ca = Math.cos(spinRad);
    const sa = Math.sin(spinRad);
    const stickPt = (dx: number, dy: number, z: number) => {
      const lx = cx + dx * ca - dy * sa;
      const ly = cy + dx * sa + dy * ca;
      const w = seatToWorld(s.dir, lx, ly);
      return pt(w.x, w.y, z);
    };
    const isAir = cz > restZ + 1.4;

    if (isAir) {
      // Airborne drop shadow only while being tossed into the groove
      const shOff = (cz - restZ) * 0.14;
      drawWorldCapsule(stickPt, 30.8, 3.5, zTop + 0.02, shOff);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
      ctx.fill();
    } else {
      // Tight ambient-occlusion seat shadow hugging the groove walls (anchors stick INSIDE trough!)
      drawWorldCapsule(stickPt, 31.2, 3.9, zTop + 0.01, 0);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
      ctx.fill();
    }

    // Solid molded glossy ivory body (cross-width 3D shading so it reads solid & dense, NEVER hollow!)
    const sTop = stickPt(0, -3.5, cz);
    const sBot = stickPt(0, 3.5, cz);
    const bodyGrad = ctx.createLinearGradient(sTop.sx, sTop.sy, sBot.sx, sBot.sy);
    bodyGrad.addColorStop(0, isAir ? '#ffffff' : '#dfd8c8');
    bodyGrad.addColorStop(0.24, '#ffffff');
    bodyGrad.addColorStop(0.58, '#f5efe2');
    bodyGrad.addColorStop(0.86, '#ddd3be');
    bodyGrad.addColorStop(1, '#b9ae97');

    drawWorldCapsule(stickPt, 30.8, 3.45, cz, 0);
    ctx.fillStyle = bodyGrad;
    ctx.fill();

    // Subtle glossy crown specular highlight along the solid ivory spine
    ctx.save();
    drawWorldCapsule(stickPt, 30.8, 3.45, cz, 0);
    ctx.clip();
    const hlL = stickPt(-29.5, -1.0, cz);
    const hlR = stickPt(29.5, -1.0, cz);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(hlL.sx, hlL.sy);
    ctx.lineTo(hlR.sx, hlR.sy);
    ctx.stroke();

    // When seated inside groove, cast subtle groove-lip overhang shade along the back edge
    if (!isAir) {
      const lipL = stickPt(-34, -3.2, cz);
      const lipR = stickPt(34, -3.2, cz);
      ctx.strokeStyle = 'rgba(12, 10, 8, 0.42)';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(lipL.sx, lipL.sy);
      ctx.lineTo(lipR.sx, lipR.sy);
      ctx.stroke();
    }
    ctx.restore();

    // Crisp subtle ceramic edge definition
    drawWorldCapsule(stickPt, 30.8, 3.45, cz, 0);
    ctx.strokeStyle = 'rgba(42, 34, 24, 0.58)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // True 3D perspective-foreshortened inlaid crimson dot (tilts naturally with the stick plane!)
    const dotTop = stickPt(0, -2.5, cz + 0.03);
    const dotBot = stickPt(0, 2.5, cz + 0.03);
    const dotGrad = ctx.createLinearGradient(dotTop.sx, dotTop.sy, dotBot.sx, dotBot.sy);
    dotGrad.addColorStop(0, '#ef4444');
    dotGrad.addColorStop(0.65, '#dc2626');
    dotGrad.addColorStop(1, '#991b1b');
    drawWorldDisc(stickPt, 2.55, cz + 0.03);
    ctx.fillStyle = dotGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(127, 29, 29, 0.55)';
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }
}

// ============================================================================
// Seat Sub-Renderers (Strict Back-to-Front Painter Order!)
// ============================================================================

function norm3dTileKey(t: string): string {
  if (t === '0m') return '5m';
  if (t === '0p') return '5p';
  if (t === '0s') return '5s';
  return t;
}

/**
 * Pure helper: returns true if `tile` is an Aka-Dora (0m/0p/0s) or matches the
 * next-tile Dora of any revealed `doraIndicators` (supports both 4P and 3P 1m<->9m).
 */
export function isDoraOrRedTile(
  tile: string,
  doraIndicators: ReadonlyArray<string>,
  mode: '4p' | '3p' = '4p',
): boolean {
  if (!tile || tile === 'back') return false;
  if (tile === '0m' || tile === '0p' || tile === '0s') return true;
  const norm = norm3dTileKey(tile);
  const nextOf = (ind: string): string => {
    const k = norm3dTileKey(ind);
    if (k.length === 2 && 'mps'.includes(k[1])) {
      const n = Number(k[0]);
      const suit = k[1];
      if (mode === '3p' && suit === 'm') return n === 1 ? '9m' : '1m';
      return `${n === 9 ? 1 : n + 1}${suit}`;
    }
    const winds = ['E', 'S', 'W', 'N'];
    const wi = winds.indexOf(k);
    if (wi >= 0) return winds[(wi + 1) % 4];
    const dragons = ['P', 'F', 'C'];
    const di = dragons.indexOf(k);
    if (di >= 0) return dragons[(di + 1) % 3];
    return '';
  };
  for (const ind of doraIndicators) {
    if (nextOf(ind) === norm) return true;
  }
  return false;
}

function drawRiverForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  seat: Table3DSeatState,
  showTsumogiri: boolean,
  skipLastIdx = -1,
  hiTileKey?: string | null,
  doraAssist?: { enabled: boolean; indicators: string[]; mode: '4p' | '3p' },
): void {
  const rv = seat.river;
  if (!rv.length) return;
  const rotQ =
    seat.dir === 'bottom' ? 0 : seat.dir === 'right' ? 3 : seat.dir === 'top' ? 2 : 1;

  interface RvItem {
    idx: number;
    x: number;
    y: number;
    wx: number;
    wy: number;
    rotQuarter: number;
    t: Table3DRiverTile;
  }
  const items: RvItem[] = [];
  const rowShift = [0, 0, 0];
  for (let i = 0; i < rv.length; i++) {
    if (i === skipLastIdx) continue;
    const t = rv[i];
    const row = Math.min(2, Math.floor(i / 6));
    const col = i < 18 ? i % 6 : 6 + (i - 18);
    const isSide = Boolean(t.riichi);
    const localW = isSide ? 47 : 35;
    const localL = isSide ? 35 : 47;
    const lx = -102 + col * 36.6 + rowShift[row] + localW * 0.5;
    // Slight +8 outward clearance for Toimen's river so row 0 never crowds the top edge of the center console!
    const baseY = seat.dir === 'top' ? 114 : 106;
    // Keep sideways Riichi tile vertically centered on the exact row midline (23.5)
    // so it NEVER drops downward or looks sunken below neighboring upright tiles!
    const ly = baseY + row * 49.0 + 23.5;
    if (isSide) rowShift[row] += 12;

    const wPos = seatToWorld(seat.dir, lx, ly);
    const isVertWorld = seat.dir === 'bottom' || seat.dir === 'top';
    const wx = isVertWorld ? localW : localL;
    const wy = isVertWorld ? localL : localW;
    const effRot = (rotQ + (isSide ? 3 : 0)) % 4;
    items.push({ idx: i, x: wPos.x, y: wPos.y, wx, wy, rotQuarter: effRot, t });
  }

  items.sort((a, bItem) => {
    if (Math.abs(a.y - bItem.y) > 14) return a.y - bItem.y;
    return Math.abs(bItem.x) - Math.abs(a.x);
  });

  for (const it of items) {
    const isSameMatch = Boolean(it.t.isSameHi || (hiTileKey && norm3dTileKey(it.t.tile) === hiTileKey));
    const isDoraMatch = Boolean(
      it.t.isDoraGlow || (doraAssist?.enabled && isDoraOrRedTile(it.t.tile, doraAssist.indicators, doraAssist.mode)),
    );
    const hl = it.t.isRonGlow
      ? 'ron'
      : it.t.isCallGlow
        ? 'call'
        : isSameMatch
          ? 'same'
          : it.t.isLast
            ? 'last'
            : 'none';
    const jitter = ((it.idx * 7) % 5 - 2) * 0.32;
    drawLaidTile3D(ctx, cam, b, {
      cx: it.x,
      cy: it.y,
      zBase: 0,
      wx: it.wx,
      wy: it.wy,
      tz: 19,
      tile: it.t.tile,
      rotQuarter: it.rotQuarter,
      dimTsumogiri: Boolean(showTsumogiri && it.t.tsumogiri),
      isDora: isDoraMatch,
      highlight: hl,
      jitterDeg: jitter,
    });
  }
}

function drawMeldsForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  seat: Table3DSeatState,
  nowMs: number,
  hiTileKey?: string | null,
  doraAssist?: { enabled: boolean; indicators: string[]; mode: '4p' | '3p' },
): boolean {
  if (!seat.melds.length) return false;
  const rotQ =
    seat.dir === 'bottom' ? 0 : seat.dir === 'right' ? 3 : seat.dir === 'top' ? 2 : 1;
  const isVertWorld = seat.dir === 'bottom' || seat.dir === 'top';

  const slam =
    seat.meldSlam && (seat.meldSlam.kind === 'meld' || seat.meldSlam.kind === 'kakan')
      ? seat.meldSlam
      : null;
  const slamT = slam ? Math.max(0, Math.min(1, (nowMs - slam.startedAt) / Math.max(1, slam.durationMs))) : 1;
  const slamActive = Boolean(slam && slamT < 1);
  const isKakanOnlySlam = Boolean(slamActive && slam?.kind === 'kakan');
  const slamOff = slamActive
    ? computeMeldSlamOffset3D(slamT, isKakanOnlySlam ? 'kakan' : 'meld')
    : { dLx: 0, dLy: 0, dZ: 0, impactProgress: 1 };

  const lastMeldIdx = seat.melds.length - 1;
  let kakanTargetIdx = -1;
  if (isKakanOnlySlam) {
    if (typeof slam?.meldIdx === 'number' && slam.meldIdx >= 0 && slam.meldIdx < seat.melds.length) {
      kakanTargetIdx = slam.meldIdx;
    } else {
      for (let i = seat.melds.length - 1; i >= 0; i--) {
        if (seat.melds[i].type === 'kakan') {
          kakanTargetIdx = i;
          break;
        }
      }
    }
  }

  interface MeldTileItem {
    x: number;
    y: number;
    zBase: number;
    wx: number;
    wy: number;
    rotQuarter: number;
    tile: string;
    isBack: boolean;
    isSlamTarget: boolean;
  }
  const list: MeldTileItem[] = [];
  const isBottom = seat.dir === 'bottom';
  let cursorRight = isBottom ? 352 : 266;
  const lyBase = isBottom ? 297 : 294;
  const baseTileW = isBottom ? 33 : 31;
  const baseTileL = isBottom ? 44 : 42;
  let slamCenterX = 0;
  let slamCenterY = 0;
  let slamCnt = 0;

  for (let mi = 0; mi < seat.melds.length; mi++) {
    const m = seat.melds[mi];
    const isWholeMeldSlam = slamActive && !isKakanOnlySlam && mi === lastMeldIdx;
    const isKakan4thSlam = isKakanOnlySlam && mi === kakanTargetIdx;
    const tiles = m.tiles || [];
    const n = tiles.length;
    for (let i = n - 1; i >= 0; i--) {
      const isSide = m.type !== 'ankan' && m.sideIdx === i;
      const isBack = m.type === 'ankan' && (i === 0 || i === n - 1);
      const localW = isSide ? baseTileL : baseTileW;
      const localL = isSide ? baseTileW : baseTileL;
      const lx = cursorRight - localW * 0.5;
      const ly = lyBase + (isSide ? (baseTileL - baseTileW) * 0.5 : 0);
      cursorRight -= localW + 1.1;

      const lxMove = lx + (isWholeMeldSlam ? slamOff.dLx : 0);
      const lyMove = ly + (isWholeMeldSlam ? slamOff.dLy : 0);
      const wPos = seatToWorld(seat.dir, lxMove, lyMove);
      const wRest = seatToWorld(seat.dir, lx, ly);
      if (isWholeMeldSlam) {
        slamCenterX += wRest.x;
        slamCenterY += wRest.y;
        slamCnt++;
      }
      list.push({
        x: wPos.x,
        y: wPos.y,
        zBase: isWholeMeldSlam ? slamOff.dZ : 0,
        wx: isVertWorld ? localW : localL,
        wy: isVertWorld ? localL : localW,
        rotQuarter: (rotQ + (isSide ? 3 : 0)) % 4,
        tile: tiles[i],
        isBack,
        isSlamTarget: isWholeMeldSlam,
      });

      if (isSide && m.type === 'kakan' && m.kakanTile) {
        const kakanSlam = isWholeMeldSlam || isKakan4thSlam;
        const stackStep = baseTileW + 0.6;
        const kLx = lx + (kakanSlam ? slamOff.dLx : 0);
        const kLy = ly - stackStep + (kakanSlam ? slamOff.dLy : 0);
        const wTop = seatToWorld(seat.dir, kLx, kLy);
        if (isKakan4thSlam) {
          const wTopRest = seatToWorld(seat.dir, lx, ly - stackStep);
          slamCenterX = wTopRest.x;
          slamCenterY = wTopRest.y;
          slamCnt = 1;
        }
        list.push({
          x: wTop.x,
          y: wTop.y,
          zBase: kakanSlam ? slamOff.dZ : 0,
          wx: isVertWorld ? localW : localL,
          wy: isVertWorld ? localL : localW,
          rotQuarter: (rotQ + 3) % 4,
          tile: m.kakanTile,
          isBack: false,
          isSlamTarget: kakanSlam,
        });
      }
    }
    cursorRight -= 7;
  }

  // Impact shock ring on the table mat the moment the curved 3D slam snaps down ("팍!")
  if (slamActive && slamOff.impactProgress > 0 && slamCnt > 0) {
    const rp = slamOff.impactProgress;
    const scx = slamCenterX / slamCnt;
    const scy = slamCenterY / slamCnt;
    drawProjectedRingOnFloor(
      ctx,
      b,
      scx,
      scy,
      20 + rp * (isKakanOnlySlam ? 58 : 74),
      `rgba(251, 191, 36, ${((1 - rp) * 0.92).toFixed(3)})`,
      3.0,
    );
    drawProjectedRingOnFloor(
      ctx,
      b,
      scx,
      scy,
      10 + rp * (isKakanOnlySlam ? 38 : 48),
      `rgba(255, 250, 224, ${((1 - rp) * 0.72).toFixed(3)})`,
      1.8,
    );
  }

  list.sort((a, bItem) => {
    if (Math.abs(a.zBase - bItem.zBase) > 8) return a.zBase - bItem.zBase;
    // Sideways meld tiles shift center Y by ~5.5 inside the SAME base row; use 14px threshold
    // so same-row meld tiles (e.g. Toimen Pon) strictly render outer->inner (left->right on left half!)
    // while Kakan stacked 4th tiles (31.6+ Y apart) still strictly respect back-to-front row depth!
    if (Math.abs(a.y - bItem.y) > 14) return a.y - bItem.y;
    return Math.abs(bItem.x) - Math.abs(a.x);
  });

  for (const it of list) {
    const isSameMatch = Boolean(!it.isBack && hiTileKey && norm3dTileKey(it.tile) === hiTileKey);
    const isDoraMatch = Boolean(
      !it.isBack && doraAssist?.enabled && isDoraOrRedTile(it.tile, doraAssist.indicators, doraAssist.mode),
    );
    drawLaidTile3D(ctx, cam, b, {
      cx: it.x,
      cy: it.y,
      zBase: it.zBase,
      wx: it.wx,
      wy: it.wy,
      tz: 19,
      tile: it.tile,
      rotQuarter: it.rotQuarter,
      isBack: it.isBack,
      isDora: isDoraMatch,
      highlight: isSameMatch
        ? 'same'
        : it.isSlamTarget && slamOff.impactProgress > 0
          ? 'last'
          : 'none',
    });
  }
  return slamActive;
}

function drawKitaForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  seat: Table3DSeatState,
  nowMs: number,
  hiTileKey?: string | null,
  doraAssist?: { enabled: boolean; indicators: string[]; mode: '4p' | '3p' },
): boolean {
  const cnt = Math.min(4, Math.max(0, seat.kitaCount || 0));
  if (!cnt) return false;
  const rotQ =
    seat.dir === 'bottom' ? 0 : seat.dir === 'right' ? 3 : seat.dir === 'top' ? 2 : 1;
  const isVertWorld = seat.dir === 'bottom' || seat.dir === 'top';
  const slam = seat.meldSlam && seat.meldSlam.kind === 'kita' ? seat.meldSlam : null;
  const slamT = slam ? Math.max(0, Math.min(1, (nowMs - slam.startedAt) / Math.max(1, slam.durationMs))) : 1;
  const slamActive = Boolean(slam && slamT < 1);
  const slamOff = slamActive
    ? computeMeldSlamOffset3D(slamT, 'kita')
    : { dLx: 0, dLy: 0, dZ: 0, impactProgress: 1 };

  // Single-row 4-Kita pocket layout (33x44 tiles, lx = 154.5 + i * 33.5, ly = 162):
  // Spans x = [138.0, 271.5], y = [140.0, 184.0] -> fits ALL 4 Kita in ONE tight horizontal row
  // with ZERO collision against Riichi rivers (<=130), Row-3 extended rivers (>=204),
  // adjacent seat's river (<=102), standing hand (>=286), AND laid-flat Hora reveal hand (>=281)!
  const items: Array<{ x: number; y: number; restX: number; restY: number; isLast: boolean }> = [];
  for (let i = 0; i < cnt; i++) {
    const isLast = i === cnt - 1;
    const lx = 154.5 + i * 33.5;
    const ly = 162;
    const wRest = seatToWorld(seat.dir, lx, ly);
    const wMove = slamActive && isLast ? seatToWorld(seat.dir, lx + slamOff.dLx, ly + slamOff.dLy) : wRest;
    items.push({ x: wMove.x, y: wMove.y, restX: wRest.x, restY: wRest.y, isLast });
  }
  items.sort((a, bItem) => {
    if (Math.abs(a.y - bItem.y) > 4) return a.y - bItem.y;
    return Math.abs(bItem.x) - Math.abs(a.x);
  });
  for (const pos of items) {
    if (slamActive && pos.isLast && slamOff.impactProgress > 0) {
      const rp = slamOff.impactProgress;
      drawProjectedRingOnFloor(ctx, b, pos.restX, pos.restY, 18 + rp * 54, `rgba(56, 189, 248, ${((1 - rp) * 0.88).toFixed(3)})`, 2.8);
    }
    const isSameN = hiTileKey === 'N';
    const isDoraN = Boolean(doraAssist?.enabled && isDoraOrRedTile('N', doraAssist.indicators, doraAssist.mode));
    drawLaidTile3D(ctx, cam, b, {
      cx: pos.x,
      cy: pos.y,
      zBase: slamActive && pos.isLast ? slamOff.dZ : 0,
      wx: isVertWorld ? 33 : 44,
      wy: isVertWorld ? 44 : 33,
      tz: 19,
      tile: 'N',
      rotQuarter: rotQ,
      isDora: isDoraN,
      highlight: isSameN
        ? 'same'
        : slamActive && pos.isLast && slamOff.impactProgress > 0
          ? 'call'
          : 'none',
    });
  }
  return slamActive;
}

function drawHandForSeat(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  seat: Table3DSeatState,
  nowMs: number,
): boolean {
  const isReveal = Boolean(seat.revealHand && seat.revealHand.length > 0);
  if (seat.dir === 'bottom' && !isReveal) return false;

  const step = 29.2;
  const leftAnchor = -242 + step * 0.5;
  // Laid-flat opponent reveal hands sit at ly=302 (inner edge 281) so they stay +9.5 units clear
  // of an adjacent seat's 4th Kita tile (right edge 271.5) with zero overlap!
  const ly = seat.dir === 'bottom' ? 280 : isReveal ? 302 : 296;

  if (isReveal && seat.revealHand) {
    const elapsedReveal = seat.revealStartedAt ? Math.max(0, nowMs - seat.revealStartedAt) : 1000;
    const prog = Math.min(1, elapsedReveal / 620);
    const tiles: Array<{ lx: number; tile: string; isWin: boolean; idx: number }> = seat.revealHand.map((t, i) => ({
      lx: leftAnchor + i * step,
      tile: t,
      isWin: false,
      idx: i,
    }));
    // Only Tsumo places the winning tile beside the hand; on Ron it stays on the discarder's river!
    if (seat.revealWinTile && seat.revealIsTsumo) {
      tiles.push({
        lx: leftAnchor + seat.revealHand.length * step + 14,
        tile: seat.revealWinTile,
        isWin: true,
        idx: seat.revealHand.length,
      });
    }
    const worldList = tiles.map((it) => {
      const w = seatToWorld(seat.dir, it.lx, ly);
      return { ...it, x: w.x, y: w.y };
    });
    worldList.sort((a, bItem) => {
      if (a.isWin !== bItem.isWin) return a.isWin ? 1 : -1;
      if (Math.abs(a.y - bItem.y) > 4) return a.y - bItem.y;
      return Math.abs(bItem.x) - Math.abs(a.x);
    });
    for (const it of worldList) {
      if (it.isWin && seat.revealIsTsumo) {
        // Z-axis vertical slam ("쾅!") from high above with crisp 2-stage tabletop bounce!
        const slam = computeTsumoSlamZ(elapsedReveal);
        const rotQ = seat.dir === 'bottom' ? 0 : seat.dir === 'right' ? 3 : seat.dir === 'top' ? 2 : 1;
        const isVert = seat.dir === 'bottom' || seat.dir === 'top';
        drawLaidTile3D(ctx, cam, b, {
          cx: it.x,
          cy: it.y,
          zBase: slam.z,
          wx: isVert ? 33 : 44,
          wy: isVert ? 44 : 33,
          tz: 19,
          tile: it.tile,
          rotQuarter: rotQ,
          highlight: 'win',
        });
      } else {
        // Subtle 16ms left-to-right domino wave so rigid tiles tip cleanly in sequence (face-up for Tenpai/Hora, face-down for Noten)!
        const tileElapsed = Math.max(0, elapsedReveal - it.idx * 16);
        const tileProg = Math.min(1, tileElapsed / 420);
        drawTippingRevealTile3D(
          ctx,
          cam,
          b,
          seat.dir,
          it.x,
          it.y,
          it.tile,
          tileProg,
          it.isWin,
          Boolean(seat.revealFaceDown),
        );
      }
    }
    return elapsedReveal < 640;
  }

  // Standing concealed opponent hand (with gap OR smooth 60fps 3D tedashi slide!)
  const dir = seat.dir as 'top' | 'left' | 'right';
  const gapIdx = seat.tedashiGapIdx ?? null;
  const slots: Array<{ x: number; y: number }> = [];
  let slideActive = false;

  if (gapIdx !== null) {
    const totalSlots = seat.concealedCount + 1;
    for (let i = 0; i < totalSlots; i++) {
      if (i === gapIdx) continue;
      const isDr = i === totalSlots - 1;
      const lx = leftAnchor + i * step + (isDr ? 11 : 0);
      slots.push(seatToWorld(dir, lx, ly));
    }
  } else {
    for (let i = 0; i < seat.concealedCount; i++) {
      const isDr = Boolean(seat.hasDrawn && i === seat.concealedCount - 1);
      const sl = computeTedashiSlideLocalX(i, seat.concealedCount, leftAnchor, step, seat.tedashiSlide, nowMs);
      if (sl.active) slideActive = true;
      const lx = sl.lx + (isDr ? 11 : 0);
      slots.push(seatToWorld(dir, lx, ly));
    }
  }

  slots.sort((a, bItem) => {
    if (Math.abs(a.y - bItem.y) > 4) return a.y - bItem.y;
    return Math.abs(bItem.x) - Math.abs(a.x);
  });
  for (const sPos of slots) {
    drawStandingOpponentTile3D(ctx, cam, b, dir, sPos.x, sPos.y);
  }
  return slideActive;
}

// ============================================================================
// 3D Native Discard Flight & 3D Surface Pond Ripples + Vertical Pillars
// ============================================================================

function drawFlightAnim3D(
  ctx: CanvasRenderingContext2D,
  cam: Table3DCamera,
  b: CameraBasis,
  fl: Table3DFlightAnim,
  nowMs: number,
  isDora = false,
): boolean {
  const t = Math.max(0, Math.min(1, (nowMs - fl.startedAt) / fl.durationMs));
  if (t >= 1) return false;

  // Rigid 100% tile dimensions (ZERO stretching!) gliding along a natural low 3D parabolic curve!
  const ease = 1 - Math.pow(1 - t, 2.75);
  const cx = fl.fromWorld.x + (fl.toWorld.x - fl.fromWorld.x) * ease;
  const cy = fl.fromWorld.y + (fl.toWorld.y - fl.fromWorld.y) * ease;
  const arcZ = Math.sin(t * Math.PI) * 30;

  const rotQ =
    (fl.seatDir === 'bottom' ? 0 : fl.seatDir === 'right' ? 3 : fl.seatDir === 'top' ? 2 : 1) +
    (fl.isRiichi ? 3 : 0);
  const isVert = (fl.seatDir === 'bottom' || fl.seatDir === 'top') !== Boolean(fl.isRiichi);
  drawLaidTile3D(ctx, cam, b, {
    cx,
    cy,
    zBase: arcZ,
    wx: isVert ? 35 : 47,
    wy: isVert ? 47 : 35,
    tz: 19,
    tile: fl.tile,
    rotQuarter: rotQ % 4,
    isDora,
    jitterDeg: (1 - ease) * 4.5,
  });
  return true;
}

function drawProjectedRingOnFloor(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  radius: number,
  strokeStyle: string,
  lineWidth: number,
  clipMinY = -375,
  clipMaxY = 375,
  zHeight = 2.5,
): void {
  const segs = 56;
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  let penDown = false;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const wx = cx + Math.cos(a) * radius;
    const wy = cy + Math.sin(a) * radius;
    if (wy < clipMinY || wy > clipMaxY || Math.abs(wx) > 382) {
      penDown = false;
      continue;
    }
    const p = projectWithBasis(b, wx, wy, zHeight);
    if (!penDown) {
      ctx.moveTo(p.sx, p.sy);
      penDown = true;
    } else {
      ctx.lineTo(p.sx, p.sy);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function draw3DFloorBloom(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  radiusWorld: number,
  innerCol: string,
  midCol: string,
  outerCol: string,
): void {
  const pC = projectWithBasis(b, cx, cy, 3);
  const pR = projectWithBasis(b, cx + radiusWorld, cy, 3);
  const pF = projectWithBasis(b, cx, cy + radiusWorld, 3);
  const rx = Math.max(8, Math.abs(pR.sx - pC.sx));
  const ry = Math.max(5, Math.abs(pF.sy - pC.sy));
  ctx.save();
  ctx.translate(pC.sx, pC.sy);
  ctx.scale(1, ry / rx);
  const grad = ctx.createRadialGradient(0, 0, rx * 0.04, 0, 0, rx);
  grad.addColorStop(0, innerCol);
  grad.addColorStop(0.42, midCol);
  grad.addColorStop(1, outerCol);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawVolumetric3DColumn(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  progress: number,
  isRon: boolean,
  radiusW = 38,
  maxH = 210,
  tiltX = 0,
  tiltY = 0,
): void {
  if (progress <= 0 || progress >= 1) return;
  const alpha = progress < 0.16 ? progress / 0.16 : Math.pow(1 - (progress - 0.16) / 0.84, 1.55);
  const h = maxH * (0.28 + 0.72 * Math.sin(Math.min(1, progress * 1.4) * Math.PI * 0.5));
  const pBase = projectWithBasis(b, cx, cy, 3);
  const pTop = projectWithBasis(b, cx + tiltX * h, cy + tiltY * h, 3 + h);
  const halfW = radiusW * pBase.scale * (0.58 + progress * 0.65);

  const drawLayer = (wMul: number, aMul: number, c0: string, c1: string, c2: string) => {
    const grad = ctx.createLinearGradient(pBase.sx, pBase.sy, pTop.sx, pTop.sy);
    grad.addColorStop(0, c0);
    grad.addColorStop(0.4, c1);
    grad.addColorStop(1, c2);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha * aMul));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(pBase.sx - halfW * wMul, pBase.sy);
    ctx.lineTo(pTop.sx - halfW * wMul * 1.38, pTop.sy);
    ctx.lineTo(pTop.sx + halfW * wMul * 1.38, pTop.sy);
    ctx.lineTo(pBase.sx + halfW * wMul, pBase.sy);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  if (isRon) {
    drawLayer(1.32, 0.72, 'rgba(249,115,22,0.85)', 'rgba(220,38,38,0.45)', 'rgba(220,38,38,0)');
    drawLayer(0.54, 0.96, 'rgba(255,253,235,0.98)', 'rgba(253,224,71,0.68)', 'rgba(251,146,60,0)');
  } else {
    drawLayer(1.38, 0.68, 'rgba(56,189,248,0.75)', 'rgba(14,165,233,0.36)', 'rgba(56,189,248,0)');
    drawLayer(0.52, 0.94, 'rgba(255,254,240,0.98)', 'rgba(253,224,71,0.64)', 'rgba(125,211,252,0)');
  }
}

function draw3DHelixRibbons(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  progress: number,
): void {
  if (progress <= 0 || progress >= 1) return;
  const alpha = progress < 0.15 ? progress / 0.15 : Math.pow(1 - (progress - 0.15) / 0.85, 1.3);
  const ribbons = 3;
  const steps = 26;
  const maxZ = 228 * Math.min(1, progress * 1.45);
  for (let r = 0; r < ribbons; r++) {
    const baseAng = (r * Math.PI * 2) / ribbons + progress * 4.4;
    ctx.save();
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const z = 5 + f * maxZ;
      const rad = 22 + f * 58 + progress * 24;
      const ang = baseAng + f * Math.PI * 2.15;
      const p = projectWithBasis(b, ox + Math.cos(ang) * rad, oy + Math.sin(ang) * rad, z);
      if (i === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    // Outer soft cyan-gold glow
    ctx.strokeStyle = r % 2 === 0
      ? `rgba(125, 211, 252, ${(alpha * 0.52).toFixed(3)})`
      : `rgba(251, 191, 36, ${(alpha * 0.56).toFixed(3)})`;
    ctx.lineWidth = 6.2 * (1 - progress * 0.45);
    ctx.lineCap = 'round';
    ctx.stroke();
    // Crisp incandescent inner filament
    ctx.strokeStyle = `rgba(255, 252, 232, ${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = 2.0 * (1 - progress * 0.35);
    ctx.stroke();
    ctx.restore();
  }
}

function draw3DFloorCracks(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  progress: number,
): void {
  if (progress <= 0 || progress >= 1) return;
  const grow = Math.min(1, progress * 4.2);
  const alpha = progress < 0.18 ? 1 : Math.pow(1 - (progress - 0.18) / 0.82, 1.4);
  const rays = 10;
  for (let i = 0; i < rays; i++) {
    const baseAngle = (i / rays) * Math.PI * 2 + 0.19;
    const rayLen = (115 + ((i * 53) % 75)) * grow;
    const segs = 5;
    ctx.save();
    ctx.beginPath();
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const jag = s === 0 || s === segs ? 0 : (((i * 19 + s * 37) % 13) - 6) * 2.4;
      const ang = baseAngle + (jag * 0.014);
      const wx = ox + Math.cos(ang) * (rayLen * f);
      const wy = oy + Math.sin(ang) * (rayLen * f);
      const p = projectWithBasis(b, wx, wy, 3.2);
      if (s === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(239, 68, 68, ${(alpha * 0.65).toFixed(3)})`;
    ctx.lineWidth = 5.4;
    ctx.stroke();
    ctx.strokeStyle = `rgba(254, 240, 138, ${(alpha * 0.94).toFixed(3)})`;
    ctx.lineWidth = 2.0;
    ctx.stroke();
    ctx.restore();
  }
}

function draw3DBallisticSparks(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  ox: number,
  oy: number,
  elapsedSec: number,
  isRon: boolean,
): void {
  const count = isRon ? 36 : 24;
  const gravity = isRon ? 540 : 110;
  for (let i = 0; i < count; i++) {
    const h1 = ((i * 73 + 17) % 100) / 100;
    const h2 = ((i * 41 + 31) % 100) / 100;
    const h3 = ((i * 89 + 7) % 100) / 100;
    const delay = isRon ? (i % 4) * 0.065 + h3 * 0.05 : h3 * 0.14;
    const lt = elapsedSec - delay;
    const life = isRon ? 0.62 + h2 * 0.34 : 0.78 + h2 * 0.36;
    if (lt <= 0 || lt >= life) continue;

    const ang = (i / count) * Math.PI * 2 + h1 * 0.55;
    const spdXY = isRon ? 130 + h2 * 220 : 38 + h2 * 95;
    const spdZ = isRon ? 185 + h1 * 210 : 175 + h1 * 155;

    const sample = (tVal: number) => {
      const tt = Math.max(0, tVal);
      const swirl = isRon ? 0 : tt * 2.4;
      const x = ox + Math.cos(ang + swirl) * spdXY * tt;
      const y = oy + Math.sin(ang + swirl) * spdXY * tt;
      let z = 8 + spdZ * tt - 0.5 * gravity * tt * tt;
      if (z < 2.5) {
        // Elastic bounce off tabletop plane (z = 2.5)
        z = 2.5 + Math.abs(z - 2.5) * 0.42;
      }
      return projectWithBasis(b, x, y, z);
    };

    const pHead = sample(lt);
    const pTail = sample(lt - (isRon ? 0.042 : 0.055));
    const fade = Math.pow(1 - lt / life, 1.35);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = isRon
      ? (i % 3 === 0 ? `rgba(255, 250, 224, ${(fade * 0.96).toFixed(3)})` : `rgba(251, 146, 60, ${(fade * 0.88).toFixed(3)})`)
      : (i % 2 === 0 ? `rgba(254, 240, 138, ${(fade * 0.92).toFixed(3)})` : `rgba(125, 211, 252, ${(fade * 0.88).toFixed(3)})`);
    ctx.lineWidth = (isRon ? 2.8 : 2.3) * (0.45 + 0.55 * fade);
    ctx.beginPath();
    ctx.moveTo(pTail.sx, pTail.sy);
    ctx.lineTo(pHead.sx, pHead.sy);
    ctx.stroke();

    ctx.fillStyle = `rgba(255, 255, 245, ${(fade * 0.95).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(pHead.sx, pHead.sy, (isRon ? 2.1 : 1.8) * fade, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export interface PondWallBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Computes the exact visible 4-wall tabletop boundary in world space:
 * intersection of the felt mat [-matEdge, +matEdge]^2 with the visible canvas viewport,
 * so waves ALWAYS bounce visibly off the actual bottom/side/top edges the player sees!
 */
export function computeVisiblePondBounds(
  b: CameraBasis,
  cssW: number,
  cssH: number,
  matEdge = 382,
): PondWallBounds {
  const solveY = (targetSy: number, loInit: number, hiInit: number) => {
    let lo = loInit;
    let hi = hiInit;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) * 0.5;
      if (projectWithBasis(b, 0, mid, 2).sy < targetSy) lo = mid;
      else hi = mid;
    }
    return (lo + hi) * 0.5;
  };
  const minY = Math.max(-matEdge, solveY(4, -matEdge, 0));
  const maxY = Math.min(matEdge, solveY(cssH - 4, 0, matEdge));

  // Solve visible X half-width near the table center Y (0) and clamp to matEdge
  let loX = 0;
  let hiX = matEdge;
  for (let i = 0; i < 14; i++) {
    const mid = (loX + hiX) * 0.5;
    if (projectWithBasis(b, mid, 0, 2).sx < cssW - 4) loX = mid;
    else hiX = mid;
  }
  const halfX = Math.min(matEdge, (loX + hiX) * 0.5);
  return { minX: -halfX, maxX: halfX, minY, maxY };
}

/**
 * O(1) physically accurate 4-Wall Method-of-Images Pond Reflection:
 * For a wave centered at (ox, oy) with radius `rad` inside the 4 walls `[minX, maxX] x [minY, maxY]`,
 * returns every wall currently hit along with its exact mirror source and wall-contact chord segment!
 */
export function computePondWallReflections(
  ox: number,
  oy: number,
  rad: number,
  bounds: number | PondWallBounds = 382,
): Array<{
  side: 'left' | 'right' | 'top' | 'bottom';
  mx: number;
  my: number;
  wallStart: { x: number; y: number };
  wallEnd: { x: number; y: number };
  penetration: number;
}> {
  const bnd: PondWallBounds =
    typeof bounds === 'number'
      ? { minX: -bounds, maxX: bounds, minY: -bounds, maxY: bounds }
      : bounds;
  const out: Array<{
    side: 'left' | 'right' | 'top' | 'bottom';
    mx: number;
    my: number;
    wallStart: { x: number; y: number };
    wallEnd: { x: number; y: number };
    penetration: number;
  }> = [];
  const walls: Array<{ side: 'left' | 'right' | 'top' | 'bottom'; dist: number }> = [
    { side: 'left', dist: ox - bnd.minX },
    { side: 'right', dist: bnd.maxX - ox },
    { side: 'top', dist: oy - bnd.minY },
    { side: 'bottom', dist: bnd.maxY - oy },
  ];
  for (const w of walls) {
    if (w.dist >= 0 && rad > w.dist) {
      const chordHalf = Math.sqrt(Math.max(0, rad * rad - w.dist * w.dist));
      const pen = rad - w.dist;
      if (w.side === 'left') {
        out.push({
          side: 'left',
          mx: 2 * bnd.minX - ox,
          my: oy,
          wallStart: { x: bnd.minX, y: Math.max(bnd.minY, oy - chordHalf) },
          wallEnd: { x: bnd.minX, y: Math.min(bnd.maxY, oy + chordHalf) },
          penetration: pen,
        });
      } else if (w.side === 'right') {
        out.push({
          side: 'right',
          mx: 2 * bnd.maxX - ox,
          my: oy,
          wallStart: { x: bnd.maxX, y: Math.max(bnd.minY, oy - chordHalf) },
          wallEnd: { x: bnd.maxX, y: Math.min(bnd.maxY, oy + chordHalf) },
          penetration: pen,
        });
      } else if (w.side === 'top') {
        out.push({
          side: 'top',
          mx: ox,
          my: 2 * bnd.minY - oy,
          wallStart: { x: Math.max(bnd.minX, ox - chordHalf), y: bnd.minY },
          wallEnd: { x: Math.min(bnd.maxX, ox + chordHalf), y: bnd.minY },
          penetration: pen,
        });
      } else {
        out.push({
          side: 'bottom',
          mx: ox,
          my: 2 * bnd.maxY - oy,
          wallStart: { x: Math.max(bnd.minX, ox - chordHalf), y: bnd.maxY },
          wallEnd: { x: Math.min(bnd.maxX, ox + chordHalf), y: bnd.maxY },
          penetration: pen,
        });
      }
    }
  }
  return out;
}

/**
 * Lightweight 60fps 2D Canvas 4-Wall Physical Pond Reflection for 2D mode (BOTH Tsumo & Ron!).
 * Reuses the exact same O(1) `computePondWallReflections` Method-of-Images physics in 2D pixel space
 * and strictly clips inside the host tabletop container `[0, W] x [0, H]`.
 */
export function runHoraPondFx2DCanvas(
  hostEl: HTMLElement,
  cx: number,
  cy: number,
  opts: { isRon: boolean; isDarkMat: boolean; durationMs?: number },
): () => void {
  const W = hostEl.clientWidth;
  const H = hostEl.clientHeight;
  if (W <= 0 || H <= 0) return () => {};

  hostEl.querySelector('.pr-play-hora-2d-canvas')?.remove();
  const cv = document.createElement('canvas');
  cv.className = 'pr-play-hora-2d-canvas';
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:48;';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(W * dpr);
  cv.height = Math.round(H * dpr);
  hostEl.appendChild(cv);

  const ctx = cv.getContext('2d');
  if (!ctx) return () => cv.remove();

  const { isRon, isDarkMat } = opts;
  const durationMs = opts.durationMs ?? 1250;
  const pond: PondWallBounds = { minX: 2, maxX: W - 2, minY: 2, maxY: H - 2 };
  const ox = Math.max(4, Math.min(W - 4, cx));
  const oy = Math.max(4, Math.min(H - 3, cy));
  // Compact, tactile 2D ripple reach (never floods across the entire wide screen!)
  const maxSpan = Math.min(Math.max(W, H) * 0.36, 320);
  const startedAt = performance.now();
  let rafId = 0;
  let stopped = false;

  const drawRing = (x: number, y: number, r: number, stroke: string, lw: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  };

  const drawBouncingWave2D = (
    nx: number,
    ny: number,
    rad: number,
    alpha: number,
    lw: number,
    pRgb: string,
    rRgb: string,
    sRgb: string,
  ) => {
    if (alpha <= 0.02 || rad <= 2) return;
    ctx.globalCompositeOperation = 'source-over';
    drawRing(nx, ny, rad, `rgba(${pRgb}, ${(alpha * (isDarkMat ? 0.34 : 0.42)).toFixed(3)})`, lw * 2.5);
    drawRing(nx, ny, rad, `rgba(${pRgb}, ${(alpha * 0.96).toFixed(3)})`, lw);
    ctx.globalCompositeOperation = 'lighter';
    drawRing(nx, ny, rad, `rgba(255, 252, 235, ${(alpha * 0.65).toFixed(3)})`, Math.max(1.2, lw * 0.48));

    const hits = computePondWallReflections(nx, ny, rad, pond);
    for (const h of hits) {
      const refFade = Math.max(0.18, 1 - h.penetration / Math.max(180, maxSpan * 0.48));
      const refA = Math.min(1, alpha * (0.64 + 0.46 * refFade));
      ctx.globalCompositeOperation = 'source-over';
      drawRing(h.mx, h.my, rad, `rgba(${rRgb}, ${(refA * (isDarkMat ? 0.38 : 0.46)).toFixed(3)})`, lw * 2.6);
      drawRing(h.mx, h.my, rad, `rgba(${rRgb}, ${(refA * 0.98).toFixed(3)})`, lw * 1.05);
      ctx.globalCompositeOperation = 'lighter';
      drawRing(h.mx, h.my, rad, `rgba(255, 255, 255, ${(refA * 0.78).toFixed(3)})`, Math.max(1.2, lw * 0.5));

      const wg = ctx.createLinearGradient(h.wallStart.x, h.wallStart.y, h.wallEnd.x, h.wallEnd.y);
      wg.addColorStop(0, `rgba(${sRgb}, 0)`);
      wg.addColorStop(0.5, `rgba(${sRgb}, ${(refA * 0.95).toFixed(3)})`);
      wg.addColorStop(1, `rgba(${sRgb}, 0)`);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = wg;
      ctx.lineWidth = 5.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(h.wallStart.x, h.wallStart.y);
      ctx.lineTo(h.wallEnd.x, h.wallEnd.y);
      ctx.stroke();
      ctx.restore();
    }
  };

  const step = (now: number) => {
    if (stopped || !cv.isConnected) return;
    const elapsed = now - startedAt;
    if (elapsed >= durationMs) {
      cv.remove();
      return;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();

    if (!isRon) {
      const bloomA = Math.max(0, 1 - elapsed / 560);
      if (bloomA > 0) {
        const br = 70 + (1 - bloomA) * 85;
        const g = ctx.createRadialGradient(ox, oy, 2, ox, oy, br);
        g.addColorStop(0, `rgba(255, 250, 220, ${(bloomA * 0.65).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(56, 189, 248, ${(bloomA * 0.34).toFixed(3)})`);
        g.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(ox - br, oy - br, br * 2, br * 2);
      }

      // Rapid-fire "파바박!" burst on impact (36->42->56ms), then naturally spacing out & fading (81->120->160ms)!
      const rings = [
        { del: 0, dur: 940, reach: 1.0, pRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '253, 224, 71', w: 3.4, aMul: 0.98 },
        { del: 36, dur: 920, reach: 0.95, pRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', rRgb: isDarkMat ? '253, 224, 71' : '217, 119, 6', sRgb: '125, 211, 252', w: 3.0, aMul: 0.94 },
        { del: 78, dur: 890, reach: 0.9, pRgb: isDarkMat ? '253, 224, 71' : '234, 88, 12', rRgb: isDarkMat ? '125, 211, 252' : '3, 105, 161', sRgb: '254, 240, 138', w: 2.7, aMul: 0.88 },
        { del: 134, dur: 850, reach: 0.84, pRgb: isDarkMat ? '125, 211, 252' : '14, 165, 233', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '186, 230, 253', w: 2.35, aMul: 0.8 },
        { del: 215, dur: 800, reach: 0.76, pRgb: isDarkMat ? '254, 240, 138' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '254, 240, 138', w: 2.0, aMul: 0.68 },
        { del: 335, dur: 740, reach: 0.68, pRgb: isDarkMat ? '56, 189, 248' : '3, 105, 161', rRgb: isDarkMat ? '254, 240, 138' : '234, 88, 12', sRgb: '125, 211, 252', w: 1.7, aMul: 0.54 },
        { del: 495, dur: 660, reach: 0.58, pRgb: isDarkMat ? '254, 240, 138' : '217, 119, 6', rRgb: isDarkMat ? '125, 211, 252' : '2, 132, 199', sRgb: '254, 240, 138', w: 1.4, aMul: 0.4 },
      ];
      for (const r of rings) {
        const p = (elapsed - r.del) / r.dur;
        if (p <= 0 || p >= 1) continue;
        const ease = 1 - Math.pow(1 - p, 2.25);
        const fade = Math.pow(1 - p, 1.35);
        drawBouncingWave2D(ox, oy, 12 + ease * maxSpan * r.reach, fade * r.aMul, r.w, r.pRgb, r.rRgb, r.sRgb);
      }
    } else {
      const nodes = [
        { dx: 0, dy: 0, del: 0, scale: 0.82, pRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', rRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', sRgb: '253, 224, 71' },
        { dx: -36, dy: -22, del: 60, scale: 0.68, pRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', rRgb: isDarkMat ? '248, 113, 113' : '185, 28, 28', sRgb: '251, 146, 60' },
        { dx: 40, dy: 24, del: 120, scale: 0.72, pRgb: isDarkMat ? '254, 240, 138' : '220, 38, 38', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '254, 240, 138' },
        { dx: -24, dy: 32, del: 180, scale: 0.62, pRgb: isDarkMat ? '248, 113, 113' : '194, 65, 12', rRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', sRgb: '252, 165, 165' },
        { dx: 28, dy: -30, del: 240, scale: 0.58, pRgb: isDarkMat ? '253, 224, 71' : '217, 119, 6', rRgb: isDarkMat ? '248, 113, 113' : '220, 38, 38', sRgb: '253, 224, 71' },
        { dx: -10, dy: 12, del: 300, scale: 0.54, pRgb: isDarkMat ? '251, 146, 60' : '220, 38, 38', rRgb: isDarkMat ? '254, 240, 138' : '234, 88, 12', sRgb: '251, 146, 60' },
      ];
      for (const n of nodes) {
        const localEl = elapsed - n.del;
        if (localEl <= 0) continue;
        const nx = Math.max(8, Math.min(W - 8, ox + n.dx));
        const ny = Math.max(8, Math.min(H - 8, oy + n.dy));

        const flashA = Math.max(0, 1 - localEl / 320);
        if (flashA > 0) {
          const br = 42 + (1 - flashA) * 48;
          const g = ctx.createRadialGradient(nx, ny, 2, nx, ny, br);
          g.addColorStop(0, `rgba(255, 252, 232, ${(flashA * 0.78).toFixed(3)})`);
          g.addColorStop(0.5, `rgba(249, 115, 22, ${(flashA * 0.42).toFixed(3)})`);
          g.addColorStop(1, 'rgba(220, 38, 38, 0)');
          ctx.fillStyle = g;
          ctx.fillRect(nx - br, ny - br, br * 2, br * 2);
        }

        for (const sub of [
          { off: 0, dur: 740, rMul: 1.0, lw: 3.1, swap: false },
          { off: 65, dur: 760, rMul: 0.88, lw: 2.4, swap: true },
          { off: 135, dur: 760, rMul: 0.76, lw: 1.9, swap: false },
        ]) {
          const sp = (localEl - sub.off) / sub.dur;
          if (sp > 0 && sp < 1) {
            const ease = 1 - Math.pow(1 - sp, 2.25);
            const fade = Math.pow(1 - sp, 1.35);
            drawBouncingWave2D(
              nx,
              ny,
              10 + ease * maxSpan * n.scale * sub.rMul,
              fade * 0.92,
              sub.lw,
              sub.swap ? n.rRgb : n.pRgb,
              sub.swap ? n.pRgb : n.rRgb,
              n.sRgb,
            );
          }
        }
      }
    }

    ctx.restore();
    rafId = requestAnimationFrame(step);
  };
  rafId = requestAnimationFrame(step);
  return () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    cv.remove();
  };
}

function drawProjectedFullCircle(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  cx: number,
  cy: number,
  radius: number,
  strokeStyle: string,
  lineWidth: number,
  zHeight = 2.5,
): void {
  const segs = 64;
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const p = projectWithBasis(b, cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, zHeight);
    if (i === 0) ctx.moveTo(p.sx, p.sy);
    else ctx.lineTo(p.sx, p.sy);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawHoraFx3D(
  ctx: CanvasRenderingContext2D,
  b: CameraBasis,
  fx: Table3DHoraFx,
  nowMs: number,
  cssW: number,
  cssH: number,
  isDarkMat = false,
): boolean {
  const rawElapsed = nowMs - fx.startedAt;
  if (rawElapsed < 0 || rawElapsed >= fx.durationMs) return false;
  const isRon = fx.kind === 'ron';
  // For Tsumo, sync the pond ripple / helix / flash eruption with the exact 140ms Z-slam impact!
  const elapsed = isRon ? rawElapsed : rawElapsed - 140;
  if (elapsed < 0) return true;
  const ox = fx.worldOrigin.x;
  const oy = fx.worldOrigin.y;
  const totalProg = elapsed / Math.max(1, fx.durationMs - (isRon ? 0 : 140));

  // Exact visible 4-wall pond boundary (clips BOTH Tsumo & Ron waves strictly inside the visible table!)
  const pond = computeVisiblePondBounds(b, cssW, cssH, 382);
  const mTL = projectWithBasis(b, pond.minX, pond.minY, 2);
  const mTR = projectWithBasis(b, pond.maxX, pond.minY, 2);
  const mBR = projectWithBasis(b, pond.maxX, pond.maxY, 2);
  const mBL = projectWithBasis(b, pond.minX, pond.maxY, 2);

  // Helper: draw a single wave + its physically accurate O(1) 4-wall Method-of-Images reflections
  // Uses high-contrast saturated base strokes (so waves & wall bounces POP clearly even on light beige!)
  // plus bright glowing crests and luminous wall-contact splash lines!
  const drawBouncingPondWave = (
    cx: number,
    cy: number,
    rad: number,
    alpha: number,
    width: number,
    primaryRgb: string,
    reflectRgb: string,
    splashRgb: string,
  ) => {
    if (alpha <= 0.02 || rad <= 2) return;
    // Primary wave (high-contrast base + bright core)
    ctx.globalCompositeOperation = 'source-over';
    drawProjectedFullCircle(ctx, b, cx, cy, rad, `rgba(${primaryRgb}, ${(alpha * (isDarkMat ? 0.34 : 0.42)).toFixed(3)})`, width * 2.6);
    drawProjectedFullCircle(ctx, b, cx, cy, rad, `rgba(${primaryRgb}, ${(alpha * 0.96).toFixed(3)})`, width);
    ctx.globalCompositeOperation = 'lighter';
    drawProjectedFullCircle(ctx, b, cx, cy, rad, `rgba(255, 252, 235, ${(alpha * 0.65).toFixed(3)})`, Math.max(1.2, width * 0.48));

    // O(1) 4-Wall Method-of-Images Reflections + Wall Contact Splash!
    const hits = computePondWallReflections(cx, cy, rad, pond);
    for (const h of hits) {
      const refFade = Math.max(0.18, 1 - h.penetration / 290);
      const refA = Math.min(1, alpha * (0.62 + 0.48 * refFade));
      // Distinct, crystal-clear reflected wave propagating back INWARD from the wall!
      ctx.globalCompositeOperation = 'source-over';
      drawProjectedFullCircle(ctx, b, h.mx, h.my, rad, `rgba(${reflectRgb}, ${(refA * (isDarkMat ? 0.38 : 0.46)).toFixed(3)})`, width * 2.8);
      drawProjectedFullCircle(ctx, b, h.mx, h.my, rad, `rgba(${reflectRgb}, ${(refA * 0.98).toFixed(3)})`, width * 1.05);
      ctx.globalCompositeOperation = 'lighter';
      drawProjectedFullCircle(ctx, b, h.mx, h.my, rad, `rgba(255, 255, 255, ${(refA * 0.78).toFixed(3)})`, Math.max(1.2, width * 0.52));

      // Luminous wall-impact splash line along the exact wall contact segment
      const pS = projectWithBasis(b, h.wallStart.x, h.wallStart.y, 4);
      const pE = projectWithBasis(b, h.wallEnd.x, h.wallEnd.y, 4);
      const wg = ctx.createLinearGradient(pS.sx, pS.sy, pE.sx, pE.sy);
      wg.addColorStop(0, `rgba(${splashRgb}, 0)`);
      wg.addColorStop(0.5, `rgba(${splashRgb}, ${(refA * 0.95).toFixed(3)})`);
      wg.addColorStop(1, `rgba(${splashRgb}, 0)`);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = wg;
      ctx.lineWidth = 5.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(pS.sx, pS.sy);
      ctx.lineTo(pE.sx, pE.sy);
      ctx.stroke();
      ctx.restore();
    }
  };

  // 1) Subtle Cinematic Focus Vignette (frames table edges without darkening the glowing core!)
  if (totalProg < 0.72) {
    const vigA = (totalProg < 0.12 ? totalProg / 0.12 : 1 - (totalProg - 0.12) / 0.6) * (isRon ? 0.34 : 0.22);
    ctx.save();
    const vig = ctx.createRadialGradient(
      cssW * 0.5,
      cssH * 0.48,
      Math.min(cssW, cssH) * 0.22,
      cssW * 0.5,
      cssH * 0.5,
      Math.max(cssW, cssH) * 0.74,
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, isRon ? `rgba(42, 8, 6, ${vigA.toFixed(3)})` : `rgba(8, 22, 42, ${vigA.toFixed(3)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, cssW, cssH);
    ctx.restore();
  }

  // 2) Surface Pond Ripple Pass — STRICTLY clipped inside the visible 4 walls for BOTH Tsumo AND Ron!
  ctx.save();
  drawPolyPath(ctx, [mTL, mTR, mBR, mBL]);
  ctx.clip();

  if (!isRon) {
    const bloomA = Math.max(0, 1 - elapsed / 680);
    if (bloomA > 0) {
      ctx.globalCompositeOperation = 'lighter';
      draw3DFloorBloom(
        ctx,
        b,
        ox,
        oy,
        145 + (1 - bloomA) * 90,
        `rgba(255, 250, 220, ${(bloomA * 0.68).toFixed(3)})`,
        `rgba(56, 189, 248, ${(bloomA * 0.36).toFixed(3)})`,
        'rgba(56, 189, 248, 0)',
      );
    }

    // Rapid-fire "파바박!" burst on impact (36->44->60ms), then naturally spacing out & tapering (90->140->185ms)!
    const rings = [
      { del: 0, dur: 1000, reach: 1.0, pRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '253, 224, 71', w: 3.4, aMul: 0.96 },
      { del: 36, dur: 960, reach: 0.94, pRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', rRgb: isDarkMat ? '253, 224, 71' : '217, 119, 6', sRgb: '125, 211, 252', w: 3.0, aMul: 0.92 },
      { del: 80, dur: 920, reach: 0.88, pRgb: isDarkMat ? '253, 224, 71' : '234, 88, 12', rRgb: isDarkMat ? '125, 211, 252' : '3, 105, 161', sRgb: '254, 240, 138', w: 2.6, aMul: 0.85 },
      { del: 140, dur: 860, reach: 0.8, pRgb: isDarkMat ? '125, 211, 252' : '14, 165, 233', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '186, 230, 253', w: 2.25, aMul: 0.74 },
      { del: 230, dur: 800, reach: 0.72, pRgb: isDarkMat ? '254, 240, 138' : '217, 119, 6', rRgb: isDarkMat ? '56, 189, 248' : '2, 132, 199', sRgb: '254, 240, 138', w: 1.9, aMul: 0.58 },
      { del: 370, dur: 720, reach: 0.62, pRgb: isDarkMat ? '56, 189, 248' : '3, 105, 161', rRgb: isDarkMat ? '254, 240, 138' : '234, 88, 12', sRgb: '125, 211, 252', w: 1.55, aMul: 0.42 },
    ];
    for (const r of rings) {
      const p = (elapsed - r.del) / r.dur;
      if (p <= 0 || p >= 1) continue;
      const ease = 1 - Math.pow(1 - p, 2.15);
      const rad = 18 + ease * 450 * r.reach;
      const alpha = Math.pow(1 - p, 1.25) * r.aMul;
      drawBouncingPondWave(ox, oy, rad, alpha, r.w, r.pRgb, r.rRgb, r.sRgb);
    }
  } else {
    // RON: 3D Floor Fracture Cracks + 4-Origin Staggered Bursts, ALL clipped & bouncing off the 4 walls!
    ctx.globalCompositeOperation = 'lighter';
    draw3DFloorCracks(ctx, b, ox, oy, elapsed / 780);

    const nodes = [
      { dx: 0, dy: 0, del: 0, maxR: 340, pRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', rRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', sRgb: '253, 224, 71' },
      { dx: -44, dy: -28, del: 85, maxR: 280, pRgb: isDarkMat ? '251, 146, 60' : '234, 88, 12', rRgb: isDarkMat ? '248, 113, 113' : '185, 28, 28', sRgb: '251, 146, 60' },
      { dx: 48, dy: 28, del: 165, maxR: 295, pRgb: isDarkMat ? '254, 240, 138' : '220, 38, 38', rRgb: isDarkMat ? '251, 191, 36' : '217, 119, 6', sRgb: '254, 240, 138' },
      { dx: -26, dy: 38, del: 245, maxR: 255, pRgb: isDarkMat ? '248, 113, 113' : '194, 65, 12', rRgb: isDarkMat ? '253, 224, 71' : '220, 38, 38', sRgb: '252, 165, 165' },
    ];
    for (const n of nodes) {
      const localEl = elapsed - n.del;
      if (localEl <= 0) continue;
      const nx = Math.max(pond.minX + 6, Math.min(pond.maxX - 6, ox + n.dx));
      const ny = Math.max(pond.minY + 6, Math.min(pond.maxY - 6, oy + n.dy));

      const flashA = Math.max(0, 1 - localEl / 360);
      if (flashA > 0) {
        ctx.globalCompositeOperation = 'lighter';
        draw3DFloorBloom(
          ctx,
          b,
          nx,
          ny,
          85 + (1 - flashA) * 75,
          `rgba(255, 252, 232, ${(flashA * 0.78).toFixed(3)})`,
          `rgba(249, 115, 22, ${(flashA * 0.44).toFixed(3)})`,
          'rgba(220, 38, 38, 0)',
        );
      }

      const p1 = localEl / 780;
      if (p1 < 1) {
        const ease = 1 - Math.pow(1 - p1, 2.2);
        drawBouncingPondWave(nx, ny, 14 + ease * n.maxR, (1 - p1) * 0.96, 3.3, n.pRgb, n.rRgb, n.sRgb);
      }
      const p2 = (localEl - 80) / 840;
      if (p2 > 0 && p2 < 1) {
        const ease = 1 - Math.pow(1 - p2, 2.15);
        drawBouncingPondWave(nx, ny, 12 + ease * (n.maxR * 0.92), (1 - p2) * 0.86, 2.5, n.rRgb, n.pRgb, n.sRgb);
      }
    }
  }
  ctx.restore(); // End strict 4-wall tabletop pond clip!

  // 3) Elevated 3D Volumetric Beams, Helix Ribbons & Ballistic Sparks (Additive 3D Lighting Pass)
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  if (!isRon) {
    const airP = elapsed / 680;
    if (airP > 0 && airP < 1) {
      const easeA = 1 - Math.pow(1 - airP, 2.1);
      drawProjectedRingOnFloor(
        ctx,
        b,
        ox,
        oy,
        24 + easeA * 115,
        `rgba(254, 240, 138, ${((1 - airP) * 0.78).toFixed(3)})`,
        2.6,
        pond.minY,
        pond.maxY,
        14 + easeA * 118,
      );
    }
    drawVolumetric3DColumn(ctx, b, ox, oy, elapsed / 760, false, 40, 215);
    draw3DHelixRibbons(ctx, b, ox, oy, elapsed / 920);
    draw3DBallisticSparks(ctx, b, ox, oy, elapsed / 1000, false);
  } else {
    const beamNodes = [
      { dx: 0, dy: 0, del: 0, h: 215, tx: 0, ty: 0 },
      { dx: -44, dy: -28, del: 85, h: 155, tx: -0.14, ty: -0.08 },
      { dx: 48, dy: 28, del: 165, h: 165, tx: 0.14, ty: 0.08 },
      { dx: -26, dy: 38, del: 245, h: 135, tx: -0.09, ty: 0.11 },
    ];
    for (const n of beamNodes) {
      const localEl = elapsed - n.del;
      if (localEl <= 0) continue;
      drawVolumetric3DColumn(ctx, b, ox + n.dx, oy + n.dy, localEl / 640, true, 32, n.h, n.tx, n.ty);
    }
    for (const halo of [
      { del: 30, dur: 580, z: 48, rMax: 140, col: '254, 240, 138' },
      { del: 110, dur: 620, z: 96, rMax: 165, col: '251, 146, 60' },
    ]) {
      const hp = (elapsed - halo.del) / halo.dur;
      if (hp > 0 && hp < 1) {
        const easeH = 1 - Math.pow(1 - hp, 2.2);
        drawProjectedRingOnFloor(
          ctx,
          b,
          ox,
          oy,
          18 + easeH * halo.rMax,
          `rgba(${halo.col}, ${((1 - hp) * 0.82).toFixed(3)})`,
          2.6,
          pond.minY,
          pond.maxY,
          halo.z,
        );
      }
    }
    draw3DBallisticSparks(ctx, b, ox, oy, elapsed / 1000, true);
  }

  ctx.restore();
  return true;
}

// ============================================================================
// Main Table3DCanvasRenderer Class (0% Idle CPU, Crisp HiDPI, Full-Bleed!)
// ============================================================================

export class Table3DCanvasRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private snapshot: Table3DSnapshot | null = null;
  private rafId = 0;
  private resizeObs: ResizeObserver | null = null;
  private observedParent: HTMLElement | null = null;
  private onTexLoaded: () => void;
  private lastCenterRect: { minX: number; maxX: number; minY: number; maxY: number } | null = null;
  private cachedConsoleKey = '';
  private cachedConsoleTex: HTMLCanvasElement | null = null;
  private cachedBackdropKey = '';
  private cachedBackdropCanvas: HTMLCanvasElement | null = null;
  private cachedSceneKey = '';
  private cachedSceneCanvas: HTMLCanvasElement | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    preloadAll3DTileTextures();
    this.onTexLoaded = () => {
      this.cachedConsoleKey = ''; // refresh dora tiles inside center console once loaded!
      this.cachedSceneKey = '';
      this.scheduleDraw();
    };
    onTexLoadedListeners.add(this.onTexLoaded);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.scheduleDraw());
      this.resizeObs.observe(canvas);
      if (canvas.parentElement) {
        this.observedParent = canvas.parentElement;
        this.resizeObs.observe(canvas.parentElement);
      }
    }
  }

  setSnapshot(snap: Table3DSnapshot): void {
    this.snapshot = snap;
    if (this.resizeObs && this.canvas.parentElement && this.canvas.parentElement !== this.observedParent) {
      if (this.observedParent) this.resizeObs.unobserve(this.observedParent);
      this.observedParent = this.canvas.parentElement;
      this.resizeObs.observe(this.observedParent);
    }
    this.scheduleDraw();
  }

  hitTestCenterBox(clientX: number, clientY: number): boolean {
    if (!this.lastCenterRect) return false;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const r = this.lastCenterRect;
    return x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY;
  }

  projectWorldToCss(p: Table3DPoint): { x: number; y: number } {
    const w = this.canvas.clientWidth || 700;
    const h = this.canvas.clientHeight || 520;
    const cam = createDefaultCamera(w, h);
    const pr = project3D(cam, p);
    return { x: pr.sx, y: pr.sy };
  }

  scheduleDraw(): void {
    if (this.rafId) return;
    this.rafId = window.requestAnimationFrame((now) => {
      this.rafId = 0;
      const keepGoing = this.renderFrame(now);
      if (keepGoing) this.scheduleDraw();
    });
  }

  destroy(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObs?.disconnect();
    this.resizeObs = null;
    onTexLoadedListeners.delete(this.onTexLoaded);
    this.snapshot = null;
    this.cachedConsoleTex = null;
    this.cachedBackdropCanvas = null;
    this.cachedBackdropKey = '';
    this.cachedSceneCanvas = null;
    this.cachedSceneKey = '';
  }

  private getBackdropCanvas(
    cssW: number,
    cssH: number,
    dpr: number,
    snap: Table3DSnapshot,
    matPal: TableMatPalette,
    customImgCv: HTMLCanvasElement | null,
  ): HTMLCanvasElement {
    const wantW = Math.round(cssW * dpr);
    const wantH = Math.round(cssH * dpr);
    const imgKey = customImgCv
      ? `${snap.customMatImage?.length || 0}:${snap.customMatImage?.slice(-24) || ''}:${customImgCv.width}x${customImgCv.height}`
      : 'none';
    const key = [
      wantW,
      wantH,
      dpr.toFixed(2),
      snap.matTheme || 'beige',
      snap.customMatColor || '',
      snap.customSurroundColor || '',
      snap.customMatImageAvgColor || '',
      snap.darkTheme ? '1' : '0',
      imgKey,
    ].join('|');
    if (this.cachedBackdropCanvas && this.cachedBackdropKey === key) {
      return this.cachedBackdropCanvas;
    }
    const off = this.cachedBackdropCanvas ?? document.createElement('canvas');
    if (off.width !== wantW || off.height !== wantH) {
      off.width = wantW;
      off.height = wantH;
    }
    const ctx = off.getContext('2d');
    if (!ctx) return off;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const cam = createDefaultCamera(cssW, cssH);
    const b = computeCameraBasis(cam);

    const useDynamicSurround = Boolean(snap.customSurroundColor || customImgCv || snap.darkTheme);
    const woodBg = ctx.createLinearGradient(0, 0, 0, cssH);
    if (useDynamicSurround) {
      const sur = resolve2DTableSurround({
        matTheme: snap.matTheme,
        customMatColor: customImgCv ? '' : snap.customMatColor,
        imageDominantColor: customImgCv ? snap.customMatImageAvgColor : '',
        darkTheme: snap.darkTheme,
        customSurroundColor: snap.customSurroundColor,
      });
      woodBg.addColorStop(0, sur.inner);
      woodBg.addColorStop(0.55, sur.swatch);
      woodBg.addColorStop(1, sur.outer);
    } else {
      woodBg.addColorStop(0, matPal.woodTop);
      woodBg.addColorStop(0.5, matPal.woodMid);
      woodBg.addColorStop(1, matPal.woodBot);
    }
    ctx.fillStyle = woodBg;
    ctx.fillRect(0, 0, cssW, cssH);

    // Subtle horizontal wood grain streaks
    ctx.save();
    ctx.strokeStyle = 'rgba(42, 26, 12, 0.08)';
    ctx.lineWidth = 2;
    for (let gy = 16; gy < cssH; gy += 28) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(cssW, gy);
      ctx.stroke();
    }
    ctx.restore();

    const pt = (x: number, y: number, z: number) => projectWithBasis(b, x, y, z);

    const matEdge = 382;
    const mTL = pt(-matEdge, -matEdge, 0);
    const mTR = pt(matEdge, -matEdge, 0);
    const mBR = pt(matEdge, matEdge, 0);
    const mBL = pt(-matEdge, matEdge, 0);

    // 1) Felt mat base (gradient or 8x8 perspective-mapped custom image!)
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    const matG = ctx.createRadialGradient(
      cssW * 0.5,
      cssH * 0.42,
      25,
      cssW * 0.5,
      cssH * 0.46,
      Math.max(cssW, cssH) * 0.62,
    );
    matG.addColorStop(0, matPal.matCenter);
    matG.addColorStop(0.55, matPal.matMid);
    matG.addColorStop(1, matPal.matEdge);
    ctx.fillStyle = matG;
    ctx.fill();
    if (customImgCv) {
      ctx.save();
      drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
      ctx.clip();
      drawTexturedQuad(ctx, customImgCv, mTL, mTR, mBR, mBL, 0, 8);

      const imgVig = ctx.createRadialGradient(
        cssW * 0.5,
        cssH * 0.44,
        Math.min(cssW, cssH) * 0.22,
        cssW * 0.5,
        cssH * 0.46,
        Math.max(cssW, cssH) * 0.72,
      );
      imgVig.addColorStop(0, 'rgba(255, 252, 240, 0.05)');
      imgVig.addColorStop(0.65, 'rgba(10, 14, 24, 0.04)');
      imgVig.addColorStop(1, 'rgba(6, 10, 18, 0.20)');
      ctx.fillStyle = imgVig;
      ctx.fillRect(0, 0, cssW, cssH);

      const drawTableLine = (x0: number, y0: number, x1: number, y1: number) => {
        const p0 = pt(x0, y0, 0.2);
        const p1 = pt(x1, y1, 0.2);
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.11)';
        ctx.lineWidth = 0.75;
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      };
      for (const sgn of [-102, 102]) {
        drawTableLine(sgn, -matEdge, sgn, -102);
        drawTableLine(sgn, 102, sgn, matEdge);
        drawTableLine(-matEdge, sgn, -102, sgn);
        drawTableLine(102, sgn, matEdge, sgn);
      }
      const bd = 266;
      drawTableLine(-bd, -bd, bd, -bd);
      drawTableLine(bd, -bd, bd, bd);
      drawTableLine(bd, bd, -bd, bd);
      drawTableLine(-bd, bd, -bd, -bd);

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
      ctx.lineWidth = 1;
      for (let wx = -matEdge + 24; wx < matEdge; wx += 24) {
        const p0 = pt(wx, -matEdge, 0.1);
        const p1 = pt(wx, matEdge, 0.1);
        ctx.beginPath();
        ctx.moveTo(p0.sx, p0.sy);
        ctx.lineTo(p1.sx, p1.sy);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2) Authentic 3D Raised Wooden Rail Bevel Frame (z = 0 -> z = +16)
    const rimEdge = 402;
    const rimZ = 16;
    const rTL = pt(-rimEdge, -rimEdge, rimZ);
    const rTR = pt(rimEdge, -rimEdge, rimZ);
    const rBR = pt(rimEdge, rimEdge, rimZ);
    const rBL = pt(-rimEdge, rimEdge, rimZ);

    ctx.save();
    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    ctx.strokeStyle = 'rgba(12, 8, 4, 0.42)';
    ctx.lineWidth = 5.5;
    ctx.stroke();

    const topWallG = ctx.createLinearGradient(rTL.sx, rTL.sy, mTL.sx, mTL.sy);
    topWallG.addColorStop(0, matPal.woodMid);
    topWallG.addColorStop(0.55, matPal.woodBot);
    topWallG.addColorStop(1, 'rgba(30, 20, 10, 0.92)');
    drawPolyPath(ctx, [rTL, rTR, mTR, mTL]);
    ctx.fillStyle = topWallG;
    ctx.fill();

    const leftWallG = ctx.createLinearGradient(rTL.sx, rTL.sy, mTL.sx, mTL.sy);
    leftWallG.addColorStop(0, matPal.woodTop);
    leftWallG.addColorStop(0.65, matPal.woodBot);
    leftWallG.addColorStop(1, 'rgba(28, 18, 10, 0.88)');
    drawPolyPath(ctx, [rTL, mTL, mBL, rBL]);
    ctx.fillStyle = leftWallG;
    ctx.fill();

    const rightWallG = ctx.createLinearGradient(rTR.sx, rTR.sy, mTR.sx, mTR.sy);
    rightWallG.addColorStop(0, matPal.woodTop);
    rightWallG.addColorStop(0.65, matPal.woodBot);
    rightWallG.addColorStop(1, 'rgba(28, 18, 10, 0.88)');
    drawPolyPath(ctx, [rTR, rBR, mBR, mTR]);
    ctx.fillStyle = rightWallG;
    ctx.fill();

    drawRoundedQuadPath(ctx, mTL, mTR, mBR, mBL, 0.02);
    ctx.strokeStyle = 'rgba(22, 16, 10, 0.72)';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    drawRoundedQuadPath(ctx, rTL, rTR, rBR, rBL, 0.025);
    ctx.strokeStyle = 'rgba(255, 240, 214, 0.34)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = customImgCv ? 'rgba(255, 255, 255, 0.15)' : matPal.diagLine;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(mTL.sx, mTL.sy);
    ctx.lineTo(mBR.sx, mBR.sy);
    ctx.moveTo(mTR.sx, mTR.sy);
    ctx.lineTo(mBL.sx, mBL.sy);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
    this.cachedBackdropCanvas = off;
    this.cachedBackdropKey = key;
    return off;
  }

  private getConsoleTexture(snap: Table3DSnapshot): HTMLCanvasElement {
    const key = [
      snap.tileBackTheme || 'amber',
      snap.matchLenLabel,
      snap.roundLabel,
      snap.remainingWall,
      snap.honba,
      snap.kyotaku,
      snap.showScoreDiff ? '1' : '0',
      getSavedLang(),
      snap.doraIndicators.join(','),
      snap.seats.map((s) => `${s.dir}:${s.wind}:${s.isDealer ? 1 : 0}:${s.isActiveTurn ? 1 : 0}:${s.riichi ? 1 : 0}:${s.score}:${s.scoreDiff ?? 0}`).join('|'),
    ].join('#');
    if (this.cachedConsoleTex && this.cachedConsoleKey === key) {
      return this.cachedConsoleTex;
    }
    this.cachedConsoleKey = key;
    this.cachedConsoleTex = renderCenterConsoleTexture(snap);
    return this.cachedConsoleTex;
  }

  private renderFrame(nowMs: number): boolean {
    const snap = this.snapshot;
    const ctx = this.ctx;
    if (!snap || !ctx) return false;

    const cssW = Math.max(1, this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 700);
    const cssH = Math.max(1, this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 500);
    const isCoarseMobile =
      typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const wantW = Math.round(cssW * dpr);
    const wantH = Math.round(cssH * dpr);
    if (this.canvas.width !== wantW || this.canvas.height !== wantH) {
      this.canvas.width = wantW;
      this.canvas.height = wantH;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    let shakeX = 0;
    let shakeY = 0;
    let punchZ = 0;
    let animating = false;
    if (snap.impactShakeAt) {
      const isRonShake = snap.horaFx?.kind === 'ron';
      const delayMs = snap.horaFx && !isRonShake ? 140 : 0;
      const se = nowMs - snap.impactShakeAt - delayMs;
      if (se < 0 && delayMs > 0) {
        animating = true;
      } else if (se >= 0 && se < 380) {
        const decay = Math.pow(1 - se / 380, 1.35);
        const amp = isRonShake ? 8.2 : 6.4;
        shakeX = Math.sin(se * 0.072) * amp * decay;
        shakeY = Math.cos(se * 0.088) * (amp * 0.78) * decay;
        punchZ = -Math.sin(Math.min(1, se / 240) * Math.PI) * (isRonShake ? 26 : 22);
        animating = true;
      }
    }

    const matPal = resolveMatTheme(snap.matTheme, snap.customMatColor);
    activeTileBack = resolveTileBackTheme(snap.tileBackTheme, snap.customTileBackColor);
    const customImgCv = getCustomMatImageCanvas(snap.customMatImage);

    const cam = createDefaultCamera(cssW, cssH);
    cam.eyeX += shakeX * 2.4;
    cam.eyeY += shakeY * 2.4;
    cam.eyeZ += punchZ;
    const b = computeCameraBasis(cam);

    const pt = (x: number, y: number, z: number) => projectWithBasis(b, x, y, z);
    const cTL = pt(-100, -100, 7);
    const cBR = pt(100, 100, 7);
    this.lastCenterRect = {
      minX: Math.min(cTL.sx, cBR.sx),
      maxX: Math.max(cTL.sx, cBR.sx),
      minY: Math.min(cTL.sy, cBR.sy),
      maxY: Math.max(cTL.sy, cBR.sy),
    };

    const byDir = (d: Table3DSeatState['dir']) => snap.seats.find((s) => s.dir === d);
    const topSeat = byDir('top');
    const leftSeat = byDir('left');
    const rightSeat = byDir('right');
    const bottomSeat = byDir('bottom');

    const activeFlight = snap.flight && nowMs - snap.flight.startedAt < snap.flight.durationMs ? snap.flight : null;
    const skipIdx = (d: Table3DSeatState['dir']) =>
      activeFlight && activeFlight.seatDir === d ? activeFlight.riverIdx : -1;

    const hiTileKey = snap.highlightTileKind ? norm3dTileKey(snap.highlightTileKind) : null;
    const doraAssist = {
      enabled: snap.assistHighlight !== false,
      indicators: snap.doraIndicators || [],
      mode: snap.mode,
    };

    const riichiStickActive = Boolean(
      snap.riichiStickAnim && nowMs - snap.riichiStickAnim.startedAt < snap.riichiStickAnim.durationMs,
    );
    if (riichiStickActive) animating = true;

    const hasSeatAnim = snap.seats.some((s) => {
      // On coarse mobile devices, skip 60Hz full-scene invalidation for subtle back-tile tedashi slides
      // so the offscreen cached scene blits at locked 60fps during every discard flight!
      if (!isCoarseMobile && s.tedashiSlide && nowMs - s.tedashiSlide.startedAt < s.tedashiSlide.durationMs) {
        return true;
      }
      if (s.meldSlam && nowMs - s.meldSlam.startedAt < s.meldSlam.durationMs) return true;
      if (s.revealHand && s.revealHand.length > 0 && s.revealStartedAt && nowMs - s.revealStartedAt < 650) {
        return true;
      }
      return false;
    });

    const backdropCv = this.getBackdropCanvas(cssW, cssH, dpr, snap, matPal, customImgCv);
    const consoleTex = this.getConsoleTexture(snap);

    const drawStaticLayers = (targetCtx: CanvasRenderingContext2D): boolean => {
      let localAnim = false;
      if (shakeX !== 0 || shakeY !== 0) {
        targetCtx.fillStyle = matPal.woodBot;
        targetCtx.fillRect(0, 0, cssW, cssH);
        targetCtx.drawImage(backdropCv, -shakeX * 0.65, -shakeY * 0.65, cssW, cssH);
      } else {
        targetCtx.drawImage(backdropCv, 0, 0, cssW, cssH);
      }

      drawCenterConsole3D(targetCtx, b, snap, consoleTex, nowMs);

      if (topSeat) {
        if (drawHandForSeat(targetCtx, cam, b, topSeat, nowMs)) localAnim = true;
        if (drawMeldsForSeat(targetCtx, cam, b, topSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
      }
      if (rightSeat) {
        if (drawMeldsForSeat(targetCtx, cam, b, rightSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
      }
      if (leftSeat) {
        if (drawHandForSeat(targetCtx, cam, b, leftSeat, nowMs)) localAnim = true;
      }
      if (rightSeat) {
        if (drawHandForSeat(targetCtx, cam, b, rightSeat, nowMs)) localAnim = true;
      }
      if (topSeat) {
        drawRiverForSeat(targetCtx, cam, b, topSeat, snap.showTsumogiri, skipIdx('top'), hiTileKey, doraAssist);
        if (drawKitaForSeat(targetCtx, cam, b, topSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
      }
      if (rightSeat) {
        if (drawKitaForSeat(targetCtx, cam, b, rightSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
        drawRiverForSeat(targetCtx, cam, b, rightSeat, snap.showTsumogiri, skipIdx('right'), hiTileKey, doraAssist);
      }
      if (leftSeat) {
        drawRiverForSeat(targetCtx, cam, b, leftSeat, snap.showTsumogiri, skipIdx('left'), hiTileKey, doraAssist);
        if (drawKitaForSeat(targetCtx, cam, b, leftSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
        if (drawMeldsForSeat(targetCtx, cam, b, leftSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
      }
      if (bottomSeat) {
        if (drawKitaForSeat(targetCtx, cam, b, bottomSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
        drawRiverForSeat(targetCtx, cam, b, bottomSeat, snap.showTsumogiri, skipIdx('bottom'), hiTileKey, doraAssist);
      }
      if (bottomSeat) {
        if (drawMeldsForSeat(targetCtx, cam, b, bottomSeat, nowMs, hiTileKey, doraAssist)) localAnim = true;
        if (drawHandForSeat(targetCtx, cam, b, bottomSeat, nowMs)) localAnim = true;
      }
      return localAnim;
    };

    // Fast path: during discard flights & Hora ripples (95%+ of animated frames!),
    // Layers 1..7 are completely static -> cache into offscreen canvas & blit in 0.2ms!
    const canCacheScene = shakeX === 0 && shakeY === 0 && !riichiStickActive && !hasSeatAnim;
    if (canCacheScene) {
      const seatKey = snap.seats
        .map((s) => {
          const rvK = s.river
            .map((r) => `${r.tile}${r.tsumogiri ? 't' : ''}${r.riichi ? 'r' : ''}${r.isLast ? 'l' : ''}${r.isRonGlow ? 'R' : ''}${r.isCallGlow ? 'C' : ''}${r.isSameHi ? 's' : ''}${r.isDoraGlow ? 'd' : ''}`)
            .join(',');
          const mK = s.melds
            .map((m) => `${m.type}:${m.tiles.join('')}:${m.sideIdx ?? -1}:${m.kakanTile ?? ''}`)
            .join(';');
          const revK = s.revealHand
            ? `${s.revealFaceDown ? 'D:' : 'U:'}${s.revealHand.join('')}+${s.revealWinTile ?? ''}`
            : '';
          return `${s.dir}|${s.concealedCount}|${s.hasDrawn ? 1 : 0}|${s.tedashiGapIdx ?? -1}|${s.kitaCount}|${rvK}|${mK}|${revK}`;
        })
        .join('||');
      const sceneKey = [
        this.cachedBackdropKey,
        this.cachedConsoleKey,
        snap.showTsumogiri ? 1 : 0,
        snap.assistHighlight !== false ? 1 : 0,
        hiTileKey || '',
        activeFlight ? `${activeFlight.seatDir}:${activeFlight.riverIdx}` : '',
        seatKey,
      ].join('##');

      if (!this.cachedSceneCanvas || this.cachedSceneKey !== sceneKey) {
        const off = this.cachedSceneCanvas ?? document.createElement('canvas');
        if (off.width !== wantW || off.height !== wantH) {
          off.width = wantW;
          off.height = wantH;
        }
        const offCtx = off.getContext('2d', { alpha: false }) || off.getContext('2d');
        if (offCtx) {
          offCtx.save();
          offCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
          offCtx.imageSmoothingEnabled = true;
          offCtx.imageSmoothingQuality = 'high';
          drawStaticLayers(offCtx);
          offCtx.restore();
          this.cachedSceneCanvas = off;
          this.cachedSceneKey = sceneKey;
        }
      }
      if (this.cachedSceneCanvas) {
        ctx.drawImage(this.cachedSceneCanvas, 0, 0, cssW, cssH);
      } else if (drawStaticLayers(ctx)) {
        animating = true;
      }
    } else {
      if (drawStaticLayers(ctx)) animating = true;
    }

    // -----------------------------------------------------------------------
    // PAINTER LAYER 8: 3D Curved Discard Flight & 3D Surface Ripples + Pillars
    // -----------------------------------------------------------------------
    if (activeFlight) {
      const flIsDora = doraAssist.enabled && isDoraOrRedTile(activeFlight.tile, doraAssist.indicators, doraAssist.mode);
      if (drawFlightAnim3D(ctx, cam, b, activeFlight, nowMs, flIsDora)) animating = true;
    }
    if (snap.horaFx) {
      if (drawHoraFx3D(ctx, b, snap.horaFx, nowMs, cssW, cssH, matPal.isDarkMat)) animating = true;
    }

    ctx.restore();
    return animating;
  }
}
