/**
 * Shared UI formatting, HTML escaping, icon SVGs, and Mahjong action helpers.
 */

export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtBytes(bytes: number): string {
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

export function fmtDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function tileSvgPath(tc: string): string {
  const norm = tc === '5mr' ? '0m' : tc === '5pr' ? '0p' : tc === '5sr' ? '0s' : tc;
  return `/portal/tiles/${encodeURIComponent(norm)}.svg`;
}

export function renderActionChip(action: string): string {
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

export function miaiModelVersionFor(mode: '4p' | '3p', bot: string): string {
  const b = bot.toLowerCase();
  return mode === '3p' ? `miai-3p-${b}` : `miai-${b}`;
}

export const SVG_UPLOAD = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
export const SVG_FILE = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>`;
export const SVG_DOWNLOAD = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`;
export const SVG_EXTERNAL = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M7 7h10v10"/></svg>`;
export const SVG_CHECK = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;

export const MIAI_BOT_TRAITS_4P: Record<string, string> = {
  B: '순수 자가학습 · 밸런스 (작혼 왕좌탁 유사 배분)',
  A: '순수 자가학습 · 1위 지향 (높은 1위 보상 배분)',
  C: '순수 자가학습 · 라스 회피 (천봉 봉황탁 7단 배분)',
  H: '자가학습 + 인간 기보 추가 학습 · 대인전 특화 (실험)',
};

export const MIAI_BOT_TRAITS_3P: Record<string, string> = {
  B: '순수 자가학습 · 3마 밸런스',
  A: '순수 자가학습 · 3마 1위 지향',
  C: '순수 자가학습 · 3마 라스 회피',
};

export const MIAI_BOT_LABELS: Record<string, string> = {
  B: 'Miai B · 균형',
  A: 'Miai A · 1등 지향',
  C: 'Miai C · 라스 회피',
  H: 'Miai H · 대인',
};

export function parseReviewIds(raw: string, library: readonly { id: string }[]): string[] {
  try {
    const ids: unknown = JSON.parse(raw);
    if (!Array.isArray(ids) || !ids.length || ids.length > library.length) return [];
    const known = new Set(library.map((row) => row.id));
    return ids.every((id) => typeof id === 'string' && known.delete(id)) ? ids : [];
  } catch {
    return [];
  }
}

export function releaseHref(value: unknown, platform: 'windows' | 'android'): string {
  const base = 'https://github.com/Hot6Mania/paipu-review/releases';
  const fallback = platform === 'android' ? base + '/latest' : base;
  if (typeof value !== 'string' || !value.startsWith(base + '/download/')) return fallback;
  const path = value.slice(base.length + 10);
  if (platform === 'android') {
    return /^(v\d+\.\d+\.\d+)\/paipu-review-\1\.apk$/.test(path) ? value : fallback;
  }
  const m = /^(win-)?(v\d+\.\d+\.\d+)\/paipu-review-setup-win-(v\d+\.\d+\.\d+)\.exe$/.exec(path);
  return m && (!m[1] || m[2] === m[3]) ? value : fallback;
}

export interface AnchoredPopoverRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface AnchoredPopoverLayout {
  left: number;
  top: number;
  placement: 'below' | 'above';
  arrowX: number;
}

/**
 * Computes fixed viewport coordinates for a help popover anchored right next to a trigger
 * button (`?`), choosing below or above based on available space and clamping cleanly inside
 * viewport margins while pointing its caret directly at the trigger's horizontal center.
 */
export function computeAnchoredPopoverPos(
  anchor: AnchoredPopoverRect,
  popWidth: number,
  popHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  opts: { gap?: number; margin?: number } = {},
): AnchoredPopoverLayout {
  const gap = opts.gap ?? 10;
  const margin = opts.margin ?? 12;
  const anchorCenterX = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(margin, viewportWidth - popWidth - margin);
  const left = Math.round(Math.max(margin, Math.min(maxLeft, anchorCenterX - popWidth / 2)));

  const spaceBelow = viewportHeight - (anchor.top + anchor.height) - margin;
  const spaceAbove = anchor.top - margin;
  const placement: 'below' | 'above' =
    spaceBelow >= popHeight + gap || spaceBelow >= spaceAbove ? 'below' : 'above';

  const rawTop =
    placement === 'below'
      ? anchor.top + anchor.height + gap
      : anchor.top - popHeight - gap;
  const maxTop = Math.max(margin, viewportHeight - popHeight - margin);
  const top = Math.round(Math.max(margin, Math.min(maxTop, rawTop)));

  const rawArrowX = anchorCenterX - left;
  const arrowX = Math.round(Math.max(16, Math.min(Math.max(16, popWidth - 16), rawArrowX)));
  return { left, top, placement, arrowX };
}
