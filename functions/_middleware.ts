/**
 * Cloudflare Pages Edge Middleware:
 * 1. Adds strict X-Robots-Tag headers to prevent search indexing.
 * 2. Blocks known search crawlers, AI scrapers, and automated bots with 403
 *    (while allowing /robots.txt so compliant crawlers respect Disallow: /).
 */

const ROBOTS_HEADER = 'noindex, nofollow, noarchive, nosnippet, noimageindex';

const BLOCKED_BOT_RE =
  /bot\b|crawler|spider|slurp|yeti|daum|naver|googlebot|bingbot|yandex|baidu|duckduckbot|sogou|exabot|facebot|ia_archiver|semrush|ahrefs|mj12bot|dotbot|petalbot|bytespider|gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic-ai|ccbot|perplexitybot|amazonbot|applebot|meta-externalagent|facebookexternalhit|twitterbot|discordbot|telegrambot|slackbot|whatsapp|kakaotalk-scrap|scrapy|python-requests|python-urllib|aiohttp|httpx|curl\/|wget\/|go-http-client|java\/|libwww|headlesschrome|phantomjs|puppeteer|playwright|selenium|lighthouse/i;

export async function onRequest(context: {
  request: Request;
  next: () => Promise<Response>;
}): Promise<Response> {
  const url = new URL(context.request.url);
  const ua = (context.request.headers.get('user-agent') || '').trim();

  // Always serve robots.txt with noindex header so crawlers observe Disallow: /
  if (url.pathname === '/robots.txt') {
    const res = await context.next();
    const out = new Response(res.body, res);
    out.headers.set('X-Robots-Tag', ROBOTS_HEADER);
    return out;
  }

  // Block missing User-Agent or known crawlers / scrapers / bots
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
  const out = new Response(response.body, response);
  out.headers.set('X-Robots-Tag', ROBOTS_HEADER);
  return out;
}
