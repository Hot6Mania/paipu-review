import './styles.css';
import { PaipuReviewApp } from './ui/app.ts';

async function bootstrap() {
  const root = document.getElementById('pr-root');
  const toast = document.getElementById('pr-toast');
  if (!root || !toast) return;
  const app = new PaipuReviewApp(root, toast);
  await app.init();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => void bootstrap());
} else {
  void bootstrap();
}
