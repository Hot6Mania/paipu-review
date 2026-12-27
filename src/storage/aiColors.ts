/**
 * Customizable AI model color palette & Miai bar gradient preferences.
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
  miaiGradient: true,
  miaiPinkPct: 12,
  miaiBlendPct: 14,
};

const STORAGE_KEY = 'pr_ai_colors_v1';

function validHex(v: unknown, fallback: string): string {
  const s = String(v ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function getAiColorPrefs(): AiColorPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AI_COLORS };
    const p = JSON.parse(raw) as Partial<AiColorPrefs>;
    return {
      prism: validHex(p.prism, DEFAULT_AI_COLORS.prism),
      pxr: validHex(p.pxr, DEFAULT_AI_COLORS.pxr),
      miaiPink: validHex(p.miaiPink, DEFAULT_AI_COLORS.miaiPink),
      miaiB: validHex(p.miaiB, DEFAULT_AI_COLORS.miaiB),
      miaiA: validHex(p.miaiA, DEFAULT_AI_COLORS.miaiA),
      miaiC: validHex(p.miaiC, DEFAULT_AI_COLORS.miaiC),
      miaiH: validHex(p.miaiH, DEFAULT_AI_COLORS.miaiH),
      miaiGradient:
        typeof p.miaiGradient === 'boolean' ? p.miaiGradient : DEFAULT_AI_COLORS.miaiGradient,
      miaiPinkPct: clampInt(p.miaiPinkPct, 5, 50, DEFAULT_AI_COLORS.miaiPinkPct),
      miaiBlendPct: clampInt(p.miaiBlendPct, 0, 40, DEFAULT_AI_COLORS.miaiBlendPct),
    };
  } catch {
    return { ...DEFAULT_AI_COLORS };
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
    prefs.miaiGradient !== DEFAULT_AI_COLORS.miaiGradient ||
    prefs.miaiPinkPct !== DEFAULT_AI_COLORS.miaiPinkPct ||
    prefs.miaiBlendPct !== DEFAULT_AI_COLORS.miaiBlendPct
  );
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

  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // ignore
    }
  }
}

export function resetAiColorPrefs(): AiColorPrefs {
  const def = { ...DEFAULT_AI_COLORS };
  applyAiColorPrefs(def, true);
  return def;
}

export function initAiColors(): void {
  applyAiColorPrefs(getAiColorPrefs(), false);
}
