import './styles.css';
import { isNativeApp, notifyNativeWebBootHealthy } from './native/androidBridge.ts';
import { initDesktopBridge } from './native/desktopBridge.ts';
import { PaipuReviewApp } from './ui/app.ts';
import { initPwaPullToRefresh } from './ui/pullToRefresh.ts';

// Auto-recover once if a dynamic chunk fails after a new deployment
window.addEventListener('vite:preloadError', () => {
  try {
    const key = 'pr_chunk_reload_ts';
    const last = Number(sessionStorage.getItem(key) || '0');
    if (Date.now() - last > 15_000) {
      sessionStorage.setItem(key, String(Date.now()));
      window.location.reload();
    }
  } catch {
    // ignore
  }
});

function registerPwaServiceWorker(): void {
  if (isNativeApp()) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (!window.location.protocol.startsWith('http')) return;
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Service Worker registration is best-effort
    });
  });
}

function renderFatalBootRecovery(err: unknown): void {
  const root = document.getElementById('pr-root') || document.body;
  const msg = err instanceof Error ? err.message : String(err || '알 수 없는 초기화 오류');
  const box = document.createElement('section');
  box.className = 'pr-card';
  box.style.maxWidth = '560px';
  box.style.margin = '48px auto';
  box.style.padding = '24px';
  box.innerHTML = `
    <h2 style="margin:0 0 10px;font-size:1.25rem">화면을 여는 중에 문제가 생겼어요</h2>
    <p style="margin:0 0 12px;line-height:1.6;font-size:0.95rem">
      임시 파일이 꼬였거나 기기 저장소에 잠시 오류가 생겼을 수 있어요. 아래 버튼으로 다시 열어 보세요.
    </p>
    <pre style="margin:0 0 16px;padding:10px;border-radius:8px;overflow:auto;font-size:0.82rem;opacity:0.85"></pre>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="pr-btn pr-btn-primary" id="pr-boot-reload">다시 열기</button>
      <button type="button" class="pr-btn" id="pr-boot-clear-sw">임시 파일 정리 후 다시 열기</button>
      <a class="pr-btn" href="/support/" target="_blank" rel="noopener noreferrer">지원 · 문의</a>
    </div>
  `;
  const pre = box.querySelector('pre');
  if (pre) pre.textContent = msg;
  root.innerHTML = '';
  root.appendChild(box);

  document.getElementById('pr-boot-reload')?.addEventListener('click', () => window.location.reload());
  document.getElementById('pr-boot-clear-sw')?.addEventListener('click', async () => {
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      // ignore
    }
    window.location.reload();
  });
}

async function bootstrap() {
  (window as unknown as { __prAppBooted?: boolean }).__prAppBooted = true;
  await initDesktopBridge();
  registerPwaServiceWorker();
  const root = document.getElementById('pr-root');
  const toast = document.getElementById('pr-toast');
  if (!root || !toast) return;
  const app = new PaipuReviewApp(root, toast);
  await app.init();
  initPwaPullToRefresh({
    isBusy: () => app.isPullToRefreshBusy(),
    shouldRestrictToTopbar: () => app.isPullToRefreshTopbarOnly(),
  });
  notifyNativeWebBootHealthy();
}

const start = () => {
  void bootstrap().catch((err) => {
    console.error('[paipu-review] fatal boot error:', err);
    renderFatalBootRecovery(err);
  });
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start);
} else {
  start();
}
