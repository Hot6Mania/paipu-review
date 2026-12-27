import './styles.css';
import { notifyNativeWebBootHealthy } from './native/androidBridge.ts';
import { initDesktopBridge } from './native/desktopBridge.ts';
import { PaipuReviewApp } from './ui/app.ts';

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

async function bootstrap() {
  (window as unknown as { __prAppBooted?: boolean }).__prAppBooted = true;
  await initDesktopBridge();
  const root = document.getElementById('pr-root');
  const toast = document.getElementById('pr-toast');
  if (!root || !toast) return;
  const app = new PaipuReviewApp(root, toast);
  await app.init();
  notifyNativeWebBootHealthy();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void bootstrap());
} else {
  void bootstrap();
}
