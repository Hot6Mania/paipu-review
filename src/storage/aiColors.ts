/**
 * Customizable AI model color palette, Miai bar gradient preferences,
 * and automatic high-contrast color recommendation for user custom models.
 *
 * Injects CSS custom properties on `document.documentElement` so both the
 * Review Viewer (`public/portal/ai.css`) and app UI (`src/styles.css`) update live.
 */

export interface AiColorPrefs {
  prism: string;
  pxr: string;
  miaiPink: string;
  miaiB: string;
  miaiA: string;
  miaiC: string;
  miaiH: string;
  /** Per-custom-model color overrides (lowercase model version -> `#rrggbb`) */
  customColors: Record<string, string>;
  /** True: Miai shared-pink gradient; False: pure solid unique model color */
  miaiGradient: boolean;
  /** Percentage of the bar dedicated to solid Miai shared pink (5..50, default 12) */
  miaiPinkPct: number;
  /** Transition blend zone width in % between unique color and pink (0..40, default 14) */
  miaiBlendPct: number;
}

export const DEFAULT_AI_COLORS: AiColorPrefs = {
  prism: '#2563eb',
  pxr: '#ea580c',
  miaiPink: '#db2777',
  miaiB: '#15803d',
  miaiA: '#dc2626',
  miaiC: '#a16207',
  miaiH: '#7c3aed',
  customColors: {},
  miaiGradient: true,
  miaiPinkPct: 12,
  miaiBlendPct: 14,
};

/**
 * Curated high-contrast accent palette for user custom models, chosen to stay
 * visually distinct from built-in Blue(Prism), Orange(PxR), Green/Red/Gold/Violet/Pink(Miai).
 */
export const CUSTOM_COLOR_PALETTE: readonly string[] = [
  '#0891b2', // Cyan
  '#0d9488', // Teal
  '#4f46e5', // Indigo
  '#c026d3', // Fuchsia
  '#65a30d', // Lime
  '#e11d48', // Rose
  '#0284c7', // Sky
  '#9333ea', // Purple
  '#059669', // Emerald
  '#d97706', // Amber
];

export const CUSTOM_COLOR_SLOTS = 8;

const STORAGE_KEY = 'pr_ai_colors_v1';

function validHex(v: unknown, fallback: string): string {
  const s = String(v ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

/** Perceptual weighted RGB distance (Redmean approximation). */
function colorDistance(hexA: string, hexB: string): number {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const rMean = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db,
  );
}

/**
 * Recommends a visually distinct high-contrast hex color for a newly added custom model,
 * maximizing perceptual distance from built-in colors and already-assigned custom models.
 */
export function recommendCustomModelColor(
  usedHexes: string[] = [],
  excludeHex?: string,
): string {
  const prefs = getAiColorPrefs();
  const occupied = new Set<string>([
    prefs.prism,
    prefs.pxr,
    prefs.miaiPink,
    prefs.miaiB,
    prefs.miaiA,
    prefs.miaiC,
    prefs.miaiH,
    ...Object.values(prefs.customColors),
    ...usedHexes.filter(isHexColor).map((c) => c.trim().toLowerCase()),
  ]);
  if (excludeHex && isHexColor(excludeHex)) {
    occupied.add(excludeHex.trim().toLowerCase());
  }

  let bestColor = CUSTOM_COLOR_PALETTE[0];
  let bestMinDist = -1;
  const occList = Array.from(occupied);

  for (const cand of CUSTOM_COLOR_PALETTE) {
    if (excludeHex && cand.toLowerCase() === excludeHex.trim().toLowerCase()) continue;
    let minDist = Infinity;
    for (const u of occList) {
      const d = colorDistance(cand, u);
      if (d < minDist) minDist = d;
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist;
      bestColor = cand;
    }
  }
  return bestColor;
}

function sanitizeCustomColors(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 32) break;
    const key = String(k || '').trim().toLowerCase();
    if (!key || key.length > 80) continue;
    if (isHexColor(v)) {
      out[key] = v.trim().toLowerCase();
      count++;
    }
  }
  return out;
}

export function getAiColorPrefs(): AiColorPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AI_COLORS, customColors: {} };
    const p = JSON.parse(raw) as Partial<AiColorPrefs>;
    return {
      prism: validHex(p.prism, DEFAULT_AI_COLORS.prism),
      pxr: validHex(p.pxr, DEFAULT_AI_COLORS.pxr),
      miaiPink: validHex(p.miaiPink, DEFAULT_AI_COLORS.miaiPink),
      miaiB: validHex(p.miaiB, DEFAULT_AI_COLORS.miaiB),
      miaiA: validHex(p.miaiA, DEFAULT_AI_COLORS.miaiA),
      miaiC: validHex(p.miaiC, DEFAULT_AI_COLORS.miaiC),
      miaiH: validHex(p.miaiH, DEFAULT_AI_COLORS.miaiH),
      customColors: sanitizeCustomColors(p.customColors),
      miaiGradient:
        typeof p.miaiGradient === 'boolean' ? p.miaiGradient : DEFAULT_AI_COLORS.miaiGradient,
      miaiPinkPct: clampInt(p.miaiPinkPct, 5, 50, DEFAULT_AI_COLORS.miaiPinkPct),
      miaiBlendPct: clampInt(p.miaiBlendPct, 0, 40, DEFAULT_AI_COLORS.miaiBlendPct),
    };
  } catch {
    return { ...DEFAULT_AI_COLORS, customColors: {} };
  }
}

export function isCustomAiColors(prefs: AiColorPrefs): boolean {
  return (
    prefs.prism !== DEFAULT_AI_COLORS.prism ||
    prefs.pxr !== DEFAULT_AI_COLORS.pxr ||
    prefs.miaiPink !== DEFAULT_AI_COLORS.miaiPink ||
    prefs.miaiB !== DEFAULT_AI_COLORS.miaiB ||
    prefs.miaiA !== DEFAULT_AI_COLORS.miaiA ||
    prefs.miaiC !== DEFAULT_AI_COLORS.miaiC ||
    prefs.miaiH !== DEFAULT_AI_COLORS.miaiH ||
    Object.keys(prefs.customColors || {}).length > 0 ||
    prefs.miaiGradient !== DEFAULT_AI_COLORS.miaiGradient ||
    prefs.miaiPinkPct !== DEFAULT_AI_COLORS.miaiPinkPct ||
    prefs.miaiBlendPct !== DEFAULT_AI_COLORS.miaiBlendPct
  );
}

function stableSlotHash(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % CUSTOM_COLOR_SLOTS;
}

/**
 * Returns a deterministic slot index (`0..7`) for any custom model version.
 */
export function getCustomModelColorSlot(version: string, prefs?: AiColorPrefs): number {
  const key = String(version || '').trim().toLowerCase();
  if (!key) return 0;
  const p = prefs ?? getAiColorPrefs();
  const keys = Object.keys(p.customColors);
  const idx = keys.indexOf(key);
  if (idx >= 0) return idx % CUSTOM_COLOR_SLOTS;
  return stableSlotHash(key);
}

/**
 * Returns the active hex color for a custom model version (falling back to palette slot).
 */
export function getCustomModelColorHex(version: string, prefs?: AiColorPrefs): string {
  const key = String(version || '').trim().toLowerCase();
  const p = prefs ?? getAiColorPrefs();
  if (key && p.customColors[key]) return p.customColors[key];
  return CUSTOM_COLOR_PALETTE[getCustomModelColorSlot(key, p) % CUSTOM_COLOR_PALETTE.length];
}

/**
 * Assigns an auto-recommended (or explicitly preferred) color to a custom model
 * and refreshes live CSS custom properties.
 */
export function registerCustomModelColor(version: string, preferredHex?: string): string {
  const key = String(version || '').trim().toLowerCase();
  if (!key) return CUSTOM_COLOR_PALETTE[0];
  const prefs = getAiColorPrefs();
  if (!preferredHex && prefs.customColors[key]) {
    applyAiColorPrefs(prefs, false);
    return prefs.customColors[key];
  }
  const color =
    preferredHex && isHexColor(preferredHex)
      ? preferredHex.trim().toLowerCase()
      : recommendCustomModelColor();
  const next: AiColorPrefs = {
    ...prefs,
    customColors: {
      ...prefs.customColors,
      [key]: color,
    },
  };
  applyAiColorPrefs(next, true);
  return color;
}

export function setCustomModelColor(version: string, hex: string): AiColorPrefs {
  const key = String(version || '').trim().toLowerCase();
  const prefs = getAiColorPrefs();
  if (!key || !isHexColor(hex)) return prefs;
  const next: AiColorPrefs = {
    ...prefs,
    customColors: {
      ...prefs.customColors,
      [key]: hex.trim().toLowerCase(),
    },
  };
  applyAiColorPrefs(next, true);
  return next;
}

export function removeCustomModelColor(version: string): void {
  const key = String(version || '').trim().toLowerCase();
  if (!key) return;
  const prefs = getAiColorPrefs();
  if (!(key in prefs.customColors)) return;
  const nextMap = { ...prefs.customColors };
  delete nextMap[key];
  applyAiColorPrefs({ ...prefs, customColors: nextMap }, true);
}

function miaiBg(
  dir: string,
  color: string,
  pink: string,
  useGrad: boolean,
  pinkPct: number,
  blendPct: number,
): string {
  if (!useGrad) return color;
  const pinkStart = Math.max(10, Math.min(95, 100 - pinkPct));
  const colorEnd = Math.max(0, pinkStart - blendPct);
  return `linear-gradient(${dir}, ${color} 0%, ${color} ${colorEnd}%, ${pink} ${pinkStart}%, ${pink} 100%)`;
}

export function applyAiColorPrefs(prefs: AiColorPrefs, persist = true): void {
  const clean: AiColorPrefs = {
    prism: validHex(prefs.prism, DEFAULT_AI_COLORS.prism),
    pxr: validHex(prefs.pxr, DEFAULT_AI_COLORS.pxr),
    miaiPink: validHex(prefs.miaiPink, DEFAULT_AI_COLORS.miaiPink),
    miaiB: validHex(prefs.miaiB, DEFAULT_AI_COLORS.miaiB),
    miaiA: validHex(prefs.miaiA, DEFAULT_AI_COLORS.miaiA),
    miaiC: validHex(prefs.miaiC, DEFAULT_AI_COLORS.miaiC),
    miaiH: validHex(prefs.miaiH, DEFAULT_AI_COLORS.miaiH),
    customColors: sanitizeCustomColors(prefs.customColors),
    miaiGradient: Boolean(prefs.miaiGradient),
    miaiPinkPct: clampInt(prefs.miaiPinkPct, 5, 50, DEFAULT_AI_COLORS.miaiPinkPct),
    miaiBlendPct: clampInt(prefs.miaiBlendPct, 0, 40, DEFAULT_AI_COLORS.miaiBlendPct),
  };

  if (typeof document !== 'undefined') {
    const s = document.documentElement.style;
    s.setProperty('--ai-c-prism', clean.prism);
    s.setProperty('--ai-c-pxr', clean.pxr);
    s.setProperty('--ai-c-miai-pink', clean.miaiPink);
    s.setProperty('--ai-c-miai-b', clean.miaiB);
    s.setProperty('--ai-c-miai-a', clean.miaiA);
    s.setProperty('--ai-c-miai-c', clean.miaiC);
    s.setProperty('--ai-c-miai-h', clean.miaiH);

    // Populate dynamic custom model color slots (--ai-c-custom-0 .. --ai-c-custom-7)
    const customEntries = Object.entries(clean.customColors);
    for (let i = 0; i < CUSTOM_COLOR_SLOTS; i++) {
      const hex = customEntries[i]?.[1] || CUSTOM_COLOR_PALETTE[i % CUSTOM_COLOR_PALETTE.length];
      s.setProperty(`--ai-c-custom-${i}`, hex);
    }
    s.setProperty('--ai-c-custom', customEntries[0]?.[1] || CUSTOM_COLOR_PALETTE[0]);

    const g = (dir: string, c: string) =>
      miaiBg(dir, c, clean.miaiPink, clean.miaiGradient, clean.miaiPinkPct, clean.miaiBlendPct);

    s.setProperty('--ai-bg-v-miai-b', g('180deg', clean.miaiB));
    s.setProperty('--ai-bg-v-miai-a', g('180deg', clean.miaiA));
    s.setProperty('--ai-bg-v-miai-c', g('180deg', clean.miaiC));
    s.setProperty('--ai-bg-v-miai-h', g('180deg', clean.miaiH));

    s.setProperty('--ai-bg-h-miai-b', g('90deg', clean.miaiB));
    s.setProperty('--ai-bg-h-miai-a', g('90deg', clean.miaiA));
    s.setProperty('--ai-bg-h-miai-c', g('90deg', clean.miaiC));
    s.setProperty('--ai-bg-h-miai-h', g('90deg', clean.miaiH));

    s.setProperty('--ai-bg-d-miai-b', g('135deg', clean.miaiB));
    s.setProperty('--ai-bg-d-miai-a', g('135deg', clean.miaiA));
    s.setProperty('--ai-bg-d-miai-c', g('135deg', clean.miaiC));
    s.setProperty('--ai-bg-d-miai-h', g('135deg', clean.miaiH));

    document.documentElement.dataset.aiMiaiSolid = clean.miaiGradient ? '0' : '1';
  }

  if (typeof window !== 'undefined') {
    const w = window as unknown as Record<string, unknown>;
    w.__paipuCustomColorSlot = (mv: string) => getCustomModelColorSlot(mv, clean);
    w.__paipuCustomColorHex = (mv: string) => getCustomModelColorHex(mv, clean);
  }

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore
    }
  }
}

export function resetAiColorPrefs(): AiColorPrefs {
  const prev = getAiColorPrefs();
  // Keep registered custom model keys with fresh recommended defaults
  const reRecommended: Record<string, string> = {};
  const used: string[] = [];
  for (const key of Object.keys(prev.customColors)) {
    const c = CUSTOM_COLOR_PALETTE[used.length % CUSTOM_COLOR_PALETTE.length];
    reRecommended[key] = c;
    used.push(c);
  }
  const def: AiColorPrefs = { ...DEFAULT_AI_COLORS, customColors: reRecommended };
  applyAiColorPrefs(def, true);
  return def;
}

export function initAiColors(): void {
  applyAiColorPrefs(getAiColorPrefs(), false);
}
