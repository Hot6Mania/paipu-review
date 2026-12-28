export type AppView =
  | 'review'
  | 'editor'
  | 'library'
  | 'analytics'
  | 'blunders'
  | 'quiz'
  | 'play'
  | 'models'
  | 'account'
  | 'viewer';

const VIEW_PATHS: Record<AppView, string> = {
  review: '/',
  editor: '/editor',
  library: '/library',
  analytics: '/analytics',
  blunders: '/blunders',
  quiz: '/quiz',
  play: '/play',
  models: '/models',
  account: '/settings',
  viewer: '/viewer',
};

const VIEW_TITLES: Record<AppView, string> = {
  review: 'paipu-review · 마작 패보 복기',
  editor: '국면 제작 · paipu-review',
  library: '복기 기록 · paipu-review',
  analytics: '내 데이터 · paipu-review',
  blunders: '악수 모음 · paipu-review',
  quiz: '퀴즈 · paipu-review',
  play: 'AI 대국 · paipu-review',
  models: '로컬 모델 · paipu-review',
  account: '설정 · paipu-review',
  viewer: '복기 · paipu-review',
};

const PATH_TO_VIEW: Record<string, AppView> = {
  '': 'review',
  '/': 'review',
  '/index.html': 'review',
  '/review': 'review',
  '/editor': 'editor',
  '/scenario': 'editor',
  '/library': 'library',
  '/analytics': 'analytics',
  '/blunders': 'blunders',
  '/quiz': 'quiz',
  '/play': 'play',
  '/models': 'models',
  '/settings': 'account',
  '/setting': 'account',
  '/account': 'account',
};

export function pathForView(v: AppView): string {
  return VIEW_PATHS[v] ?? '/';
}

export function titleForView(v: AppView): string {
  return VIEW_TITLES[v] ?? VIEW_TITLES.review;
}

export function viewFromLocation(pathname: string, hash = ''): Exclude<AppView, 'viewer'> {
  const normPath = String(pathname || '/')
    .replace(/\/+$/, '')
    .toLowerCase();
  if (normPath === '/viewer') return 'library';
  const fromPath = PATH_TO_VIEW[normPath];
  if (fromPath && fromPath !== 'review' && fromPath !== 'viewer') {
    return fromPath;
  }

  // Fallback for legacy hash routes (e.g. #/quiz, #/library)
  const rawHash = String(hash || '').replace(/^#/, '');
  if (rawHash.startsWith('/')) {
    const hashPath = rawHash.split('?')[0].replace(/\/+$/, '').toLowerCase();
    const fromHash = PATH_TO_VIEW[hashPath];
    if (fromHash && fromHash !== 'viewer') {
      return fromHash;
    }
  }
  return 'review';
}
