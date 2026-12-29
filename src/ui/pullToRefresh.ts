import { isNativeApp } from '../native/androidBridge.ts';
import { getSavedLang, translateText } from './i18n.ts';

export interface PullToRefreshOptions {
  /** Return true while a review, model download, or URL conversion is in progress. */
  isBusy?: () => boolean;
  /** Return true on interactive canvas/board views where only dragging from the topbar should trigger PTR. */
  shouldRestrictToTopbar?: () => boolean;
  /** Custom refresh action (defaults to SW update check + location.reload). */
  onRefresh?: () => Promise<void> | void;
  /** Force activation even outside standalone PWA mode (used for tests / local preview). */
  forceEnable?: boolean;
  /** Enable mouse drag simulation for desktop preview pages (never enabled in production). */
  allowMouseDrag?: boolean;
  /** Container to mount the floating pill inside (defaults to document.body). */
  mountHost?: HTMLElement;
  /** Optional scroll container instead of window (used for embedded mobile-frame preview). */
  scrollContainer?: HTMLElement;
}

export const PTR_DEAD_ZONE_PX = 8;
export const PTR_THRESHOLD_PX = 56;
export const PTR_MAX_PULL_PX = 96;
const PTR_DAMPING_DIVISOR = 105;
const RING_CIRCUMFERENCE = 2 * Math.PI * 9; // r = 9

export function isPwaStandaloneMode(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if (isNativeApp()) return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches) ||
    Boolean(window.matchMedia?.('(display-mode: fullscreen)').matches)
  );
}

/** Smooth rubber-band damping matching native mobile browser pull-to-refresh feel (~100px raw drag to trigger). */
export function computePullDistance(rawDy: number): number {
  if (rawDy <= PTR_DEAD_ZONE_PX) return 0;
  const effective = rawDy - PTR_DEAD_ZONE_PX;
  return PTR_MAX_PULL_PX * (1 - Math.exp(-effective / PTR_DAMPING_DIVISOR));
}

function hasOpenModalOrDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector(
      '.pr-modal-backdrop:not(.hidden), .pr-guide-modal-backdrop:not(.hidden), #rv-miai-report-modal, [role="dialog"]:not(.hidden)',
    ),
  );
}

function isIgnoredInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      'input, textarea, select, [contenteditable="true"], canvas, .rv-board, [data-no-ptr]',
    )
  ) {
    return true;
  }
  return false;
}

function hasScrolledAncestor(target: EventTarget | null, stopAt?: HTMLElement): boolean {
  if (!(target instanceof Element) || typeof window === 'undefined') return false;
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement && el !== stopAt) {
    const htmlEl = el as HTMLElement;
    if (htmlEl.scrollTop > 1 && htmlEl.scrollHeight > htmlEl.clientHeight + 2) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

async function defaultRefreshAction(): Promise<void> {
  try {
    if ('serviceWorker' in navigator) {
      const reg = await Promise.race([
        navigator.serviceWorker.getRegistration(),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 350)),
      ]);
      if (reg) {
        await Promise.race([
          reg.update().catch(() => {}),
          new Promise<void>((resolve) => setTimeout(resolve, 450)),
        ]);
      }
    }
  } catch {
    // Best-effort SW check before reloading
  }
  window.location.reload();
}

export function initPwaPullToRefresh(options: PullToRefreshOptions = {}): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }
  if (!options.forceEnable && !isPwaStandaloneMode()) {
    return () => {};
  }

  const host = options.mountHost || document.body;
  const scrollEl = options.scrollContainer || null;
  const eventTarget: EventTarget = scrollEl || window;

  const pill = document.createElement('div');
  pill.className = 'pr-ptr-pill';
  pill.setAttribute('role', 'status');
  pill.setAttribute('aria-live', 'polite');
  pill.setAttribute('aria-hidden', 'true');
  if (options.mountHost && options.mountHost !== document.body) {
    pill.classList.add('is-contained');
  }
  pill.innerHTML = `
    <span class="pr-ptr-icon" aria-hidden="true">
      <svg class="pr-ptr-svg" width="20" height="20" viewBox="0 0 24 24" fill="none">
        <circle class="pr-ptr-ring-bg" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" />
        <circle class="pr-ptr-ring-fg" cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"
          stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}" stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}" />
        <path class="pr-ptr-arrow" d="M12 7.5v7.5m0 0-3-3m3 3 3-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </span>
    <span class="pr-ptr-label"></span>
  `;
  host.appendChild(pill);

  const ringFg = pill.querySelector<SVGCircleElement>('.pr-ptr-ring-fg');
  const arrow = pill.querySelector<SVGPathElement>('.pr-ptr-arrow');
  const label = pill.querySelector<HTMLSpanElement>('.pr-ptr-label');

  const tr = (ko: string): string => translateText(ko, getSavedLang());

  let tracking = false;
  let pulling = false;
  let refreshing = false;
  let readyHapticFired = false;
  let blocked = false;
  let startX = 0;
  let startY = 0;
  let currentPull = 0;

  const getScrollTop = (): number => {
    if (scrollEl) return scrollEl.scrollTop;
    return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
  };

  const setVisual = (pullPx: number, state: 'idle' | 'pulling' | 'ready' | 'refreshing' | 'blocked'): void => {
    const progress = Math.max(0, Math.min(1, pullPx / PTR_THRESHOLD_PX));
    pill.classList.toggle('is-dragging', state === 'pulling' || state === 'ready' || state === 'blocked');
    pill.classList.toggle('is-ready', state === 'ready');
    pill.classList.toggle('is-refreshing', state === 'refreshing');
    pill.classList.toggle('is-blocked', state === 'blocked');
    pill.setAttribute('aria-hidden', state === 'idle' ? 'true' : 'false');

    if (state === 'idle') {
      pill.style.opacity = '0';
      pill.style.transform = 'translate(-50%, -48px) scale(0.92)';
      if (ringFg) ringFg.style.strokeDashoffset = RING_CIRCUMFERENCE.toFixed(2);
      if (arrow) arrow.style.transform = 'rotate(0deg)';
      return;
    }

    if (state === 'refreshing') {
      pill.style.opacity = '1';
      pill.style.transform = 'translate(-50%, 10px) scale(1)';
      if (ringFg) ringFg.style.strokeDashoffset = (RING_CIRCUMFERENCE * 0.35).toFixed(2);
      if (label) label.textContent = tr('새로고침하고 있어요');
      return;
    }

    const offsetY = Math.round(Math.min(54, -22 + pullPx * 0.72));
    const opacity = Math.min(1, progress * 1.35);
    const scale = state === 'ready' ? 1.03 : 0.94 + progress * 0.06;
    pill.style.opacity = opacity.toFixed(3);
    pill.style.transform = `translate(-50%, ${offsetY}px) scale(${scale.toFixed(3)})`;

    if (ringFg) {
      const dashOffset = RING_CIRCUMFERENCE * (1 - progress * 0.88);
      ringFg.style.strokeDashoffset = dashOffset.toFixed(2);
    }
    if (arrow) {
      const deg = state === 'ready' ? 180 : Math.round(progress * 180);
      arrow.style.transform = `rotate(${deg}deg)`;
    }
    if (label) {
      if (state === 'blocked') {
        label.textContent = tr('작업이 끝난 뒤 새로고침해 주세요');
      } else if (state === 'ready') {
        label.textContent = tr('놓으면 새로고침해요');
      } else {
        label.textContent = tr('당겨서 새로고침');
      }
    }
  };

  const resetVisual = (): void => {
    tracking = false;
    pulling = false;
    blocked = false;
    readyHapticFired = false;
    currentPull = 0;
    setVisual(0, 'idle');
  };

  const beginGesture = (x: number, y: number, target: EventTarget | null): void => {
    if (refreshing) return;
    if (getScrollTop() > 4) return;
    if (hasOpenModalOrDialog()) return;
    if (isIgnoredInteractiveTarget(target)) return;
    if (options.shouldRestrictToTopbar?.()) {
      const inTopbar = target instanceof Element && Boolean(target.closest('.topbar'));
      if (!inTopbar) return;
    }
    if (hasScrolledAncestor(target, scrollEl || undefined)) return;

    tracking = true;
    pulling = false;
    readyHapticFired = false;
    blocked = Boolean(options.isBusy?.());
    startX = x;
    startY = y;
    currentPull = 0;
  };

  const moveGesture = (x: number, y: number, preventDefault: () => void): void => {
    if (!tracking || refreshing) return;
    if (getScrollTop() > 4 && !pulling) {
      resetVisual();
      return;
    }
    const dx = x - startX;
    const dy = y - startY;

    if (!pulling) {
      // Only abort on clear upward scroll intent; ignore 0px or tiny jitter right after touchstart
      if (dy < -12) {
        tracking = false;
        return;
      }
      // Only abort on clear horizontal swipe intent so slightly diagonal pulls still trigger reliably
      if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        tracking = false;
        return;
      }
      // Claim downward overscroll early on iOS Safari before WebKit locks into native rubber-band scroll
      if (dy > 2 && dy >= Math.abs(dx)) {
        preventDefault();
      }
      if (dy < PTR_DEAD_ZONE_PX) return;
      pulling = true;
    }

    if (dy <= PTR_DEAD_ZONE_PX) {
      currentPull = 0;
      setVisual(0, 'idle');
      return;
    }

    preventDefault();
    currentPull = computePullDistance(dy);

    if (blocked) {
      // Allow slight feedback so the user understands refresh is safely paused during active work
      setVisual(Math.min(currentPull, PTR_THRESHOLD_PX * 0.72), 'blocked');
      return;
    }

    if (currentPull >= PTR_THRESHOLD_PX) {
      if (!readyHapticFired) {
        readyHapticFired = true;
        try {
          navigator.vibrate?.(10);
        } catch {
          // ignore
        }
      }
      setVisual(currentPull, 'ready');
    } else {
      readyHapticFired = false;
      setVisual(currentPull, 'pulling');
    }
  };

  const endGesture = (): void => {
    if (!tracking && !pulling) return;
    const shouldFire = pulling && !blocked && currentPull >= PTR_THRESHOLD_PX && !refreshing;
    tracking = false;
    pulling = false;

    if (!shouldFire) {
      resetVisual();
      return;
    }

    refreshing = true;
    setVisual(PTR_THRESHOLD_PX, 'refreshing');

    const action = options.onRefresh || defaultRefreshAction;
    Promise.resolve()
      .then(() => action())
      .catch(() => {})
      .finally(() => {
        if (options.onRefresh) {
          refreshing = false;
          resetVisual();
        } else {
          // Safety valve in case reload is ever prevented by the browser
          setTimeout(() => {
            refreshing = false;
            resetVisual();
          }, 3000);
        }
      });
  };

  const onTouchStart = (ev: Event): void => {
    const tev = ev as TouchEvent;
    if (tev.touches.length !== 1) {
      if (pulling) resetVisual();
      tracking = false;
      return;
    }
    const touch = tev.touches[0];
    beginGesture(touch.clientX, touch.clientY, tev.target);
  };

  const onTouchMove = (ev: Event): void => {
    const tev = ev as TouchEvent;
    if (tev.touches.length !== 1) {
      if (pulling) resetVisual();
      tracking = false;
      return;
    }
    const touch = tev.touches[0];
    moveGesture(touch.clientX, touch.clientY, () => {
      if (tev.cancelable) tev.preventDefault();
    });
  };

  const onTouchEnd = (): void => {
    endGesture();
  };

  eventTarget.addEventListener('touchstart', onTouchStart, { passive: true });
  eventTarget.addEventListener('touchmove', onTouchMove, { passive: false });
  eventTarget.addEventListener('touchend', onTouchEnd, { passive: true });
  eventTarget.addEventListener('touchcancel', onTouchEnd, { passive: true });

  // Optional mouse drag support strictly for desktop preview / local-test.html
  let mouseDown = false;
  const onMouseDown = (ev: Event): void => {
    const mev = ev as MouseEvent;
    if (mev.button !== 0) return;
    mouseDown = true;
    beginGesture(mev.clientX, mev.clientY, mev.target);
  };
  const onMouseMove = (ev: Event): void => {
    if (!mouseDown) return;
    const mev = ev as MouseEvent;
    if ((mev.buttons & 1) === 0) {
      mouseDown = false;
      endGesture();
      return;
    }
    moveGesture(mev.clientX, mev.clientY, () => {
      if (mev.cancelable) mev.preventDefault();
    });
  };
  const onMouseUp = (): void => {
    if (!mouseDown) return;
    mouseDown = false;
    endGesture();
  };

  if (options.allowMouseDrag) {
    eventTarget.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  return () => {
    eventTarget.removeEventListener('touchstart', onTouchStart);
    eventTarget.removeEventListener('touchmove', onTouchMove);
    eventTarget.removeEventListener('touchend', onTouchEnd);
    eventTarget.removeEventListener('touchcancel', onTouchEnd);
    if (options.allowMouseDrag) {
      eventTarget.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }
    pill.remove();
  };
}
