/**
 * Keyboard cycling helpers for fast tile entry in Board Studio ('국면 제작')
 * and Review Board-Edit ('국면 편집').
 *
 * - Digit 1..9: cycles suits in `m -> s -> p -> z` order (e.g. `1` -> 1m -> 1s -> 1p -> 1z(E) -> 1m)
 * - Digit 0: cycles red fives (`5mr -> 5sr -> 5pr`)
 * - Suit m/s/p/z: cycles ranks within that suit (`m` -> 1m -> 2m -> ... -> 9m -> 1m)
 * - Matches `KeyboardEvent.code` first so Korean/IME layouts work without switching to English.
 */

export type TileCycleKey =
  | { kind: 'rank'; rank: number }
  | { kind: 'red5' }
  | { kind: 'suit'; suit: 'm' | 's' | 'p' | 'z' };

const HONOR_CODES = ['E', 'S', 'W', 'N', 'P', 'F', 'C'] as const;

const RED_TO_PLAIN: Record<string, string> = {
  '5mr': '5m',
  '5sr': '5s',
  '5pr': '5p',
};

export interface KeyboardEventLike {
  key?: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

export function parseTileCycleKey(ev: KeyboardEventLike): TileCycleKey | null {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return null;

  const code = ev.code || '';
  if (/^(Digit|Numpad)[0-9]$/.test(code)) {
    const d = Number(code.charAt(code.length - 1));
    return d === 0 ? { kind: 'red5' } : { kind: 'rank', rank: d };
  }
  if (code === 'KeyM') return { kind: 'suit', suit: 'm' };
  if (code === 'KeyS') return { kind: 'suit', suit: 's' };
  if (code === 'KeyP') return { kind: 'suit', suit: 'p' };
  if (code === 'KeyZ') return { kind: 'suit', suit: 'z' };

  const key = (ev.key || '').toLowerCase();
  if (/^[0-9]$/.test(key)) {
    const d = Number(key);
    return d === 0 ? { kind: 'red5' } : { kind: 'rank', rank: d };
  }
  if (key === 'm' || key === 's' || key === 'p' || key === 'z') {
    return { kind: 'suit', suit: key };
  }
  return null;
}

export function getTileCycleCandidates(
  cycleKey: TileCycleKey,
  opts: { is3p: boolean; akaEnabled?: boolean },
): string[] {
  const { is3p, akaEnabled = true } = opts;

  if (cycleKey.kind === 'red5') {
    if (!akaEnabled) return [];
    return is3p ? ['5sr', '5pr'] : ['5mr', '5sr', '5pr'];
  }

  if (cycleKey.kind === 'rank') {
    const r = cycleKey.rank;
    const out: string[] = [];
    if (!is3p || r === 1 || r === 9) out.push(`${r}m`);
    out.push(`${r}s`);
    out.push(`${r}p`);
    if (r >= 1 && r <= 7) out.push(HONOR_CODES[r - 1]);
    return out;
  }

  if (cycleKey.suit === 'm') {
    return is3p ? ['1m', '9m'] : ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m'];
  }
  if (cycleKey.suit === 's') {
    return ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s'];
  }
  if (cycleKey.suit === 'p') {
    return ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p'];
  }
  return [...HONOR_CODES];
}

export function nextCycleTile(
  currentTile: string | null,
  candidates: readonly string[],
  isAvailable?: (tc: string) => boolean,
): string | null {
  if (!candidates.length) return null;
  const ok = (tc: string) => (isAvailable ? isAvailable(tc) : true);

  let idx = currentTile ? candidates.indexOf(currentTile) : -1;
  if (idx < 0 && currentTile && RED_TO_PLAIN[currentTile]) {
    idx = candidates.indexOf(RED_TO_PLAIN[currentTile]);
  }

  const start = idx >= 0 ? (idx + 1) % candidates.length : 0;
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[(start + i) % candidates.length];
    if (ok(cand)) return cand;
  }
  return null;
}
