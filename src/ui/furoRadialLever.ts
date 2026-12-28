/**
 * Hybrid 4-Direction Radial Furo Lever + 1-Tap Popover for Scenario Studio.
 * Combines instant 0.3s 4-direction joystick drag (inspired by mahjong-score)
 * with authentic mahjong legality (Chi 3-shape Kamicha-sideways, 4-copy deck limits,
 * red-five control, Daiminkan/Ankan/Kakan) and zero-friction 1-tap fallback.
 */

import { sortMjaiTiles } from '../engines/boardEdit.ts';
import type { GameMode } from '../engines/types.ts';
import { kindToTileStr, tileKind } from '../play/riichiGame.ts';
import { pnumForMode, type MeldType, type ScenarioMeld } from '../editor/scenarioTypes.ts';
import { baseTileCode } from '../editor/scenarioValidator.ts';

export type FuroLeverAction = 'chi' | 'pon' | 'kan';
export type FuroDir = 'left' | 'up' | 'right' | 'down';

export interface FuroDirOption {
  dir: FuroDir;
  label: string;
  subLabel: string;
  meldType: MeldType;
  tiles: string[];
  called: string;
  consumed: string[];
  fromSeat?: number;
  sidePos: 'left' | 'mid' | 'right' | null;
  /** If upgrading an existing pon via kakan, the target pon's meld id */
  upgradePonId?: string;
  disabled: boolean;
  disabledReason?: string;
}

export interface BuildFuroOptionsArgs {
  action: FuroLeverAction;
  baseTile: string;
  mode: GameMode;
  akaEnabled: boolean;
  useRed: boolean;
  ownerSeat: number;
  existingMelds: ScenarioMeld[];
  remainingByTile: Record<string, number>;
}

function redVariantForKind(k: number, mode: GameMode, akaEnabled: boolean): string | null {
  if (!akaEnabled) return null;
  if (k === 4 && mode === '4p') return '5mr';
  if (k === 13) return '5pr';
  if (k === 22) return '5sr';
  return null;
}

function allocSameKindTiles(
  k: number,
  count: number,
  mode: GameMode,
  akaEnabled: boolean,
  preferRed: boolean,
  remainingByTile: Record<string, number>,
): string[] | null {
  const plain = kindToTileStr(k, false);
  const red = redVariantForKind(k, mode, akaEnabled);
  const plainRem = remainingByTile[plain] ?? 0;
  const redRem = red ? (remainingByTile[red] ?? 0) : 0;
  if (plainRem + redRem < count) return null;

  const out: string[] = [];
  let pLeft = plainRem;
  let rLeft = redRem;
  if (preferRed && red && rLeft > 0) {
    out.push(red);
    rLeft--;
  }
  while (out.length < count) {
    if (pLeft > 0) {
      out.push(plain);
      pLeft--;
    } else if (red && rLeft > 0) {
      out.push(red);
      rLeft--;
    } else {
      return null;
    }
  }
  return out;
}

function allocSingleKind(
  k: number,
  mode: GameMode,
  akaEnabled: boolean,
  preferRed: boolean,
  remCopy: Record<string, number>,
): string | null {
  const plain = kindToTileStr(k, false);
  const red = redVariantForKind(k, mode, akaEnabled);
  if (preferRed && red && (remCopy[red] ?? 0) > 0) {
    remCopy[red]--;
    return red;
  }
  if ((remCopy[plain] ?? 0) > 0) {
    remCopy[plain]--;
    return plain;
  }
  if (red && (remCopy[red] ?? 0) > 0) {
    remCopy[red]--;
    return red;
  }
  return null;
}

/**
 * Pure computation of all 4 directional slots for a Furo lever (`chi` / `pon` / `kan`).
 */
export function buildFuroDirectionOptions(
  args: BuildFuroOptionsArgs,
): Record<FuroDir, FuroDirOption | null> {
  const { action, baseTile, mode, akaEnabled, useRed, ownerSeat, existingMelds, remainingByTile } = args;
  const pnum = pnumForMode(mode);
  const k = tileKind(baseTile);
  const out: Record<FuroDir, FuroDirOption | null> = {
    left: null,
    up: null,
    right: null,
    down: null,
  };
  if (k < 0) return out;

  const kamicha = (ownerSeat + pnum - 1) % pnum;
  const shimocha = (ownerSeat + 1) % pnum;
  const toimen = pnum === 4 ? (ownerSeat + 2) % 4 : undefined;
  const wantRed = useRed || baseTile.endsWith('r');

  if (action === 'pon') {
    const tiles = allocSameKindTiles(k, 3, mode, akaEnabled, wantRed, remainingByTile);
    const fallback = [baseTileCode(baseTile), baseTileCode(baseTile), baseTileCode(baseTile)];
    const effTiles = tiles ?? fallback;
    const called = effTiles[0];
    const consumed = effTiles.slice(1);
    const disabled = !tiles;
    const reason = disabled ? '남은 패 부족 (3장 필요)' : undefined;

    out.left = {
      dir: 'left',
      label: '상가 퐁',
      subLabel: '좌측 눕힘',
      meldType: 'pon',
      tiles: sortMjaiTiles(effTiles),
      called,
      consumed,
      fromSeat: kamicha,
      sidePos: 'left',
      disabled,
      disabledReason: reason,
    };
    if (toimen != null) {
      out.up = {
        dir: 'up',
        label: '대면 퐁',
        subLabel: '중앙 눕힘',
        meldType: 'pon',
        tiles: sortMjaiTiles(effTiles),
        called,
        consumed,
        fromSeat: toimen,
        sidePos: 'mid',
        disabled,
        disabledReason: reason,
      };
    }
    out.right = {
      dir: 'right',
      label: '하가 퐁',
      subLabel: '우측 눕힘',
      meldType: 'pon',
      tiles: sortMjaiTiles(effTiles),
      called,
      consumed,
      fromSeat: shimocha,
      sidePos: 'right',
      disabled,
      disabledReason: reason,
    };
    return out;
  }

  if (action === 'chi') {
    if (mode === '3p' || k >= 27) return out;
    const num = (k % 9) + 1;
    const shapes: Array<{ dir: FuroDir; label: string; subLabel: string; others: [number, number] | null }> = [
      {
        dir: 'left',
        label: '하위 치',
        subLabel: num >= 3 ? `${num - 2}${num - 1}[${num}]` : '불가',
        others: num >= 3 ? [k - 2, k - 1] : null,
      },
      {
        dir: 'up',
        label: '간짱 치',
        subLabel: num >= 2 && num <= 8 ? `${num - 1}[${num}]${num + 1}` : '불가',
        others: num >= 2 && num <= 8 ? [k - 1, k + 1] : null,
      },
      {
        dir: 'right',
        label: '상위 치',
        subLabel: num <= 7 ? `[${num}]${num + 1}${num + 2}` : '불가',
        others: num <= 7 ? [k + 1, k + 2] : null,
      },
    ];

    for (const sh of shapes) {
      if (!sh.others) continue;
      const remCopy = { ...remainingByTile };
      const cCalled = allocSingleKind(k, mode, akaEnabled, wantRed, remCopy);
      const c1 = allocSingleKind(sh.others[0], mode, akaEnabled, wantRed, remCopy);
      const c2 = allocSingleKind(sh.others[1], mode, akaEnabled, wantRed, remCopy);
      const ok = Boolean(cCalled && c1 && c2);
      const fallbackCalled = kindToTileStr(k, false);
      const fallbackCons = [kindToTileStr(sh.others[0], false), kindToTileStr(sh.others[1], false)];
      const effCalled = cCalled ?? fallbackCalled;
      const effCons = ok ? [c1!, c2!] : fallbackCons;
      out[sh.dir] = {
        dir: sh.dir,
        label: sh.label,
        subLabel: `${sh.subLabel} · 상가`,
        meldType: 'chi',
        tiles: sortMjaiTiles([effCalled, ...effCons]),
        called: effCalled,
        consumed: effCons,
        fromSeat: kamicha,
        sidePos: 'left',
        disabled: !ok,
        disabledReason: ok ? undefined : '남은 패 부족',
      };
    }
    return out;
  }

  // action === 'kan'
  const existingPon = existingMelds.find((m) => m.type === 'pon' && tileKind(m.tiles[0]) === k);
  const tiles4 = allocSameKindTiles(k, 4, mode, akaEnabled, wantRed, remainingByTile);
  const fallback4 = [baseTileCode(baseTile), baseTileCode(baseTile), baseTileCode(baseTile), baseTileCode(baseTile)];
  const eff4 = tiles4 ?? fallback4;

  if (existingPon) {
    const remCopy = { ...remainingByTile };
    const added = allocSingleKind(k, mode, akaEnabled, wantRed, remCopy);
    const okKakan = Boolean(added);
    const effAdded = added ?? baseTileCode(baseTile);
    const diff = existingPon.fromSeat != null ? (existingPon.fromSeat - ownerSeat + pnum) % pnum : pnum - 1;
    const sp: 'left' | 'mid' | 'right' =
      pnum === 3 ? (diff === 1 ? 'right' : 'left') : diff === 1 ? 'right' : diff === 2 ? 'mid' : 'left';
    out.up = {
      dir: 'up',
      label: '가깡',
      subLabel: '기존 퐁에 추가',
      meldType: 'kakan',
      tiles: sortMjaiTiles([...existingPon.tiles, effAdded]),
      called: existingPon.called || existingPon.tiles[0],
      consumed: existingPon.consumed,
      fromSeat: existingPon.fromSeat,
      sidePos: sp,
      upgradePonId: existingPon.id,
      disabled: !okKakan,
      disabledReason: okKakan ? undefined : '남은 패 부족 (1장 필요)',
    };
  } else {
    const dis4 = !tiles4;
    const r4 = dis4 ? '남은 패 부족 (4장 필요)' : undefined;
    out.left = {
      dir: 'left',
      label: '상가 대명깡',
      subLabel: '좌측 눕힘',
      meldType: 'daiminkan',
      tiles: sortMjaiTiles(eff4),
      called: eff4[0],
      consumed: eff4.slice(1),
      fromSeat: kamicha,
      sidePos: 'left',
      disabled: dis4,
      disabledReason: r4,
    };
    if (toimen != null) {
      out.up = {
        dir: 'up',
        label: '대면 대명깡',
        subLabel: '중앙 눕힘',
        meldType: 'daiminkan',
        tiles: sortMjaiTiles(eff4),
        called: eff4[0],
        consumed: eff4.slice(1),
        fromSeat: toimen,
        sidePos: 'mid',
        disabled: dis4,
        disabledReason: r4,
      };
    }
    out.right = {
      dir: 'right',
      label: '하가 대명깡',
      subLabel: '우측 눕힘',
      meldType: 'daiminkan',
      tiles: sortMjaiTiles(eff4),
      called: eff4[0],
      consumed: eff4.slice(1),
      fromSeat: shimocha,
      sidePos: 'right',
      disabled: dis4,
      disabledReason: r4,
    };
  }

  // Always offer Ankan on Down (disabled if existing pon or <4 tiles)
  const canAnkan = !existingPon && Boolean(tiles4);
  out.down = {
    dir: 'down',
    label: '암깡',
    subLabel: '멘젠 유지',
    meldType: 'ankan',
    tiles: sortMjaiTiles(eff4),
    called: '',
    consumed: eff4,
    fromSeat: undefined,
    sidePos: null,
    disabled: !canAnkan,
    disabledReason: existingPon ? '이미 퐁 상태' : !tiles4 ? '남은 패 부족 (4장 필요)' : undefined,
  };
  return out;
}

function svgCode(tc: string): string {
  if (tc === '5mr') return '0m';
  if (tc === '5pr') return '0p';
  if (tc === '5sr') return '0s';
  return tc;
}

function resolveTileImgSrc(tc: string): string {
  const code = svgCode(tc);
  const w = typeof window !== 'undefined' ? (window as unknown as { HoloPortal?: { tiles?: { getTileUrl?: (c: string) => string } } }) : null;
  const cached = w?.HoloPortal?.tiles?.getTileUrl?.(code);
  return cached || `/portal/tiles/${encodeURIComponent(code)}.svg`;
}

function miniTileHtml(tc: string, side = false, back = false): string {
  if (back) {
    return `<span class="pr-ed-tile is-xs is-back"><span class="pr-ed-tile-back-inner"></span></span>`;
  }
  return `<span class="pr-ed-tile is-xs${side ? ' is-side' : ''}"><img src="${resolveTileImgSrc(tc)}" alt="${tc}" decoding="sync" draggable="false" /></span>`;
}

export function renderFuroOptionPreview(opt: FuroDirOption): string {
  if (opt.meldType === 'ankan') {
    return `<span class="pr-ed-meld-grp">${miniTileHtml('back', false, true)}${miniTileHtml(opt.tiles[1] || opt.tiles[0])}${miniTileHtml(opt.tiles[2] || opt.tiles[0])}${miniTileHtml('back', false, true)}</span>`;
  }
  const called = opt.called || opt.tiles[0];
  const others = [...opt.tiles];
  const ci = others.indexOf(called);
  if (ci >= 0) others.splice(ci, 1);

  if (opt.meldType === 'kakan') {
    const added = others.pop() || called;
    const stack = `<span class="pr-ed-kakan-stack">${miniTileHtml(added, true)}${miniTileHtml(called, true)}</span>`;
    if (opt.sidePos === 'right') return `<span class="pr-ed-meld-grp">${others.map((x) => miniTileHtml(x)).join('')}${stack}</span>`;
    if (opt.sidePos === 'mid') return `<span class="pr-ed-meld-grp">${miniTileHtml(others[0] || called)}${stack}${miniTileHtml(others[1] || called)}</span>`;
    return `<span class="pr-ed-meld-grp">${stack}${others.map((x) => miniTileHtml(x)).join('')}</span>`;
  }

  const side = miniTileHtml(called, true);
  if (opt.sidePos === 'right') return `<span class="pr-ed-meld-grp">${others.map((x) => miniTileHtml(x)).join('')}${side}</span>`;
  if (opt.sidePos === 'mid') {
    const mid = Math.floor(others.length / 2);
    return `<span class="pr-ed-meld-grp">${others.slice(0, mid).map((x) => miniTileHtml(x)).join('')}${side}${others.slice(mid).map((x) => miniTileHtml(x)).join('')}</span>`;
  }
  return `<span class="pr-ed-meld-grp">${side}${others.map((x) => miniTileHtml(x)).join('')}</span>`;
}

/**
 * Attach 60fps 4-direction radial joystick drag + short-tap popover handler
 * to `[data-furo-lever="chi" | "pon" | "kan"]` buttons inside `root`.
 */
export function attachFuroLeverHandlers(
  root: HTMLElement,
  opts: {
    getOptions: (action: FuroLeverAction) => Record<FuroDir, FuroDirOption | null>;
    onCommit: (option: FuroDirOption) => void;
    onTap: (action: FuroLeverAction) => void;
  },
): void {
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-furo-lever]');
  buttons.forEach((btn) => {
    btn.addEventListener('pointerdown', (downEv) => {
      if (btn.disabled || downEv.button !== 0) return;
      const action = btn.dataset.furoLever as FuroLeverAction;
      if (!action) return;
      downEv.preventDefault();
      downEv.stopPropagation();

      const dirOptions = opts.getOptions(action);
      const originX = downEv.clientX;
      const originY = downEv.clientY;
      const vw = window.innerWidth || 800;
      const vh = window.innerHeight || 600;
      const hudX = Math.max(146, Math.min(vw - 146, originX));
      const hudY = Math.max(108, Math.min(vh - 108, originY));

      let hudEl: HTMLElement | null = null;
      let knobEl: HTMLElement | null = null;
      let activeDir: FuroDir | 'center' = 'center';
      let hudOpened = false;
      let holdTimer: number | null = null;

      btn.classList.add('is-holding');

      const ensureHud = () => {
        if (hudEl) return;
        hudOpened = true;
        hudEl = document.createElement('div');
        hudEl.className = 'pr-furo-hud';
        hudEl.style.left = `${hudX}px`;
        hudEl.style.top = `${hudY}px`;

        const slotHtml = (dir: FuroDir) => {
          const item = dirOptions[dir];
          if (!item) return `<div class="pr-furo-slot is-${dir} is-empty"></div>`;
          return `
            <div class="pr-furo-slot is-${dir}${item.disabled ? ' is-disabled' : ''}" data-hud-dir="${dir}">
              ${renderFuroOptionPreview(item)}
              <span class="pr-furo-slot-lbl">${item.label}</span>
              <span class="pr-furo-slot-sub">${item.disabledReason || item.subLabel}</span>
            </div>
          `;
        };

        hudEl.innerHTML = `
          ${slotHtml('up')}
          ${slotHtml('left')}
          <div class="pr-furo-core">
            <div class="pr-furo-knob"></div>
          </div>
          ${slotHtml('right')}
          ${slotHtml('down')}
        `;
        document.body.appendChild(hudEl);
        knobEl = hudEl.querySelector<HTMLElement>('.pr-furo-knob');
      };

      // Press-and-hold (~170ms) opens the 4-direction HUD even before moving!
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        ensureHud();
      }, 170);

      const updateHudDir = (nextDir: FuroDir | 'center', kx: number, ky: number) => {
        if (knobEl) {
          knobEl.style.transform = `translate3d(${kx.toFixed(1)}px, ${ky.toFixed(1)}px, 0)`;
        }
        if (hudEl && nextDir !== activeDir) {
          hudEl.querySelectorAll<HTMLElement>('.pr-furo-slot').forEach((s) => {
            s.classList.toggle('is-active', s.dataset.hudDir === nextDir);
          });
        }
        activeDir = nextDir;
      };

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - originX;
        const dy = moveEv.clientY - originY;
        const dist = Math.hypot(dx, dy);
        if (!hudOpened && dist >= 8) {
          if (holdTimer !== null) {
            window.clearTimeout(holdTimer);
            holdTimer = null;
          }
          ensureHud();
        }
        if (!hudOpened) return;

        const maxR = 22;
        const damped = maxR * Math.tanh(dist / 22);
        const kx = dist > 0.1 ? (dx / dist) * damped : 0;
        const ky = dist > 0.1 ? (dy / dist) * damped : 0;

        let nextDir: FuroDir | 'center' = 'center';
        if (dist >= 12) {
          const ax = Math.abs(dx);
          const ay = Math.abs(dy);
          // Diagonal hysteresis prevents jitter on 45-degree boundary
          if ((activeDir === 'left' || activeDir === 'right') && ax + 4 >= ay) {
            nextDir = dx >= 0 ? 'right' : 'left';
          } else if ((activeDir === 'up' || activeDir === 'down') && ay + 4 >= ax) {
            nextDir = dy >= 0 ? 'down' : 'up';
          } else if (ax >= ay) {
            nextDir = dx >= 0 ? 'right' : 'left';
          } else {
            nextDir = dy >= 0 ? 'down' : 'up';
          }
        }
        updateHudDir(nextDir, kx, ky);
      };

      const cleanup = () => {
        if (holdTimer !== null) {
          window.clearTimeout(holdTimer);
          holdTimer = null;
        }
        btn.classList.remove('is-holding');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (hudEl) {
          hudEl.remove();
          hudEl = null;
        }
      };

      const onUp = () => {
        const wasHud = hudOpened;
        const pickedDir = activeDir;
        cleanup();
        if (!wasHud) {
          opts.onTap(action);
          return;
        }
        if (pickedDir !== 'center') {
          const chosen = dirOptions[pickedDir];
          if (chosen && !chosen.disabled) {
            opts.onCommit(chosen);
          }
        }
      };

      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  });
}
