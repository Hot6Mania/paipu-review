/**
 * Cloudflare Pages Edge Middleware:
 * 1. Allows social link-preview crawlers (Discord, KakaoTalk, Slack, Telegram, X, Facebook)
 *    to fetch clean Open Graph preview metadata & site icon thumbnails.
 * 2. Keeps search engines, AI scrapers, and automated bots blocked with 403 + strict X-Robots-Tag.
 */

const PAGE_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src 'self' https://cdn.jsdelivr.net data:; img-src 'self' data: blob: https://cdn.discordapp.com https://media.discordapp.net https://avatars.githubusercontent.com https://github.com; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; script-src-attr 'none'";
const ROBOTS_HEADER = 'noindex, nofollow, noarchive, nosnippet, noimageindex';
const PREVIEW_ROBOTS_HEADER = 'noindex, nofollow';

const PREVIEW_BOT_RE =
  /discordbot|twitterbot|facebookexternalhit|slackbot|telegrambot|whatsapp|kakaotalk-scrap|kakaotalk/i;

const BLOCKED_BOT_RE =
  /bot\b|crawler|spider|slurp|yeti|daum|naver|googlebot|bingbot|yandex|baidu|duckduckbot|sogou|exabot|facebot|ia_archiver|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic-ai|ccbot|perplexitybot|amazonbot|applebot|meta-externalagent|scrapy|python-requests|python-urllib|aiohttp|httpx|curl\/|wget\/|go-http-client|java\/|libwww|headlesschrome|phantomjs|puppeteer|playwright|selenium|lighthouse/i;

const TAB_META: Record<string, { title: string; description: string }> = {
  '/': {
    title: 'paipu-review · 마작 패보 복기',
    description: '로컬에 저장된 모델로 바로 쓰는 4인·3인 마작 패보 복기, 통계, 퀴즈, AI 대국',
  },
  '/library': {
    title: '복기 기록 · paipu-review',
    description: '4인·3인 마작 복기 기록, 기간·모델·플랫폼별 통계 및 플레이 스타일 요약',
  },
  '/analytics': {
    title: '내 데이터 · paipu-review',
    description: '레이팅 추이 · 1판 평균 EV 손실 · 상황별 정확도 분해 · 모델 비교 분석',
  },
  '/blunders': {
    title: '악수 모음 · paipu-review',
    description: '복기 기록에서 추출한 악수·대악수·북마크 국면 모아보기',
  },
  '/quiz': {
    title: '퀴즈 · paipu-review',
    description: '내 실전 악수·리치·후로·오라스 승부처 국면 기반 마작 복습 퀴즈',
  },
  '/play': {
    title: 'AI 대국 · paipu-review',
    description: '로컬 Miai · Epsilon-Prism · PxR 모델과 4인·3인 실시간 마작 AI 대국 및 즉시 복기',
  },
  '/models': {
    title: '로컬 모델 · paipu-review',
    description: 'Epsilon-Prism · Miai · PxR 브라우저 로컬 AI 모델 관리',
  },
  '/account': {
    title: '계정 · paipu-review',
    description: '클라우드 동기화 · 플랫폼별 닉네임 및 기본 복기 모델 설정',
  },
  '/viewer': {
    title: 'AI 복기 뷰어 · paipu-review',
    description: '국면별 AI 추천 · EV 손실 · 타가 텐파이·방총 위험도 분석 및 What-If 국면 편집',
  },
};

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPreviewHtml(url: URL): string {
  const normPath = url.pathname.replace(/\/+$/, '').toLowerCase() || '/';
  const meta = TAB_META[normPath] || TAB_META['/'];
  const canonicalUrl = `${url.origin}${normPath === '/' ? '/' : normPath}`;
  const imageUrl = `${url.origin}/icon-512.png?v=2`;

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escHtml(meta.title)}</title>
  <meta name="description" content="${escHtml(meta.description)}" />
  <meta name="theme-color" content="#3b82f6" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="paipu-review" />
  <meta property="og:url" content="${escHtml(canonicalUrl)}" />
  <meta property="og:title" content="${escHtml(meta.title)}" />
  <meta property="og:description" content="${escHtml(meta.description)}" />
  <meta property="og:image" content="${escHtml(imageUrl)}" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="512" />
  <meta property="og:image:height" content="512" />
  <meta property="og:image:alt" content="paipu-review" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${escHtml(meta.title)}" />
  <meta name="twitter:description" content="${escHtml(meta.description)}" />
  <meta name="twitter:image" content="${escHtml(imageUrl)}" />
</head>
<body>
  <h1>${escHtml(meta.title)}</h1>
  <p>${escHtml(meta.description)}</p>
</body>
</html>`;
}

async function serve(context: {
  request: Request;
  next: () => Promise<Response>;
}): Promise<Response> {
  const url = new URL(context.request.url);
  const ua = (context.request.headers.get('user-agent') || '').trim();

  // Always serve robots.txt so compliant crawlers observe rules
  if (url.pathname === '/robots.txt') {
    const res = await context.next();
    const out = new Response(res.body, res);
    out.headers.set('X-Robots-Tag', PREVIEW_ROBOTS_HEADER);
    return out;
  }

  // Allow link-preview bots (Discord, KakaoTalk, Slack, Telegram, X, Facebook)
  if (ua && PREVIEW_BOT_RE.test(ua)) {
    if (url.pathname.startsWith('/api/')) {
      return new Response('Forbidden', {
        status: 403,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Robots-Tag': ROBOTS_HEADER,
          'Cache-Control': 'no-store',
        },
      });
    }
    if (/\.(png|ico|svg|jpg|jpeg|webp)$/i.test(url.pathname)) {
      const res = await context.next();
      const out = new Response(res.body, res);
      out.headers.set('X-Robots-Tag', PREVIEW_ROBOTS_HEADER);
      return out;
    }
    return new Response(buildPreviewHtml(url), {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'X-Robots-Tag': PREVIEW_ROBOTS_HEADER,
        'Cache-Control': 'no-store',
      },
    });
  }

  // Block missing User-Agent or known search crawlers / scrapers / bots
  if (!ua || BLOCKED_BOT_RE.test(ua)) {
    return new Response('Forbidden', {
      status: 403,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Robots-Tag': ROBOTS_HEADER,
        'Cache-Control': 'no-store',
      },
    });
  }

  const response = await context.next();
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  // Prevent SPA fallback (/index.html) from ever being served or poison-cached
  // with `immutable` headers for missing JS/CSS/WASM/asset files during deploys.
  const isStaticAssetReq =
    url.pathname.startsWith('/assets/') ||
    /\.(?:js|mjs|css|wasm|wgsl|json|svg|png|ico|webp|webmanifest)$/i.test(url.pathname);
  if (isStaticAssetReq && ct.includes('text/html')) {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': ROBOTS_HEADER,
      },
    });
  }
  const out = new Response(response.body, response);
  out.headers.set('X-Robots-Tag', ROBOTS_HEADER);
  return out;
}

export async function onRequest(context: Parameters<typeof serve>[0]): Promise<Response> {
  const out = await serve(context);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('X-Frame-Options', 'DENY');
  out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  const html = out.headers.get('Content-Type')?.toLowerCase().includes('text/html');
  if (html && !out.headers.has('Content-Security-Policy')) {
    out.headers.set('Content-Security-Policy', out.headers.get('X-Robots-Tag') === PREVIEW_ROBOTS_HEADER
      ? "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      : PAGE_CSP);
  }
  if (html) {
    out.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    out.headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  }
  return out;
}
