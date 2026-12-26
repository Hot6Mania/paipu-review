/**
 * Cloudflare Pages Function: strict allowlist streaming proxy for official
 * Epsilon-Prism (KoutaChan/Epsilon) and Miai (nanomena/mikiri) GitHub Releases.
 *
 * Streams weights directly from GitHub Releases to the user's browser so the
 * app can save models into local OPFS with one click without hosting weights.
 */

const ALLOWED_MODELS: Record<string, { url: string; fileName: string }> = {
  'prism-4p-v760': {
    url: 'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/epsilon-prism-v760.zip',
    fileName: 'epsilon-prism-v760.zip',
  },
  'prism-3p-u3-v413': {
    url: 'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-3p-u3-v413/epsilon-prism-3p-u3-v413.zip',
    fileName: 'epsilon-prism-3p-u3-v413.zip',
  },
  'miai-4p-2613': {
    url: 'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-2613.safetensors',
    fileName: 'riichi-4p-2613.safetensors',
  },
  'miai-4p-h-2613': {
    url: 'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-H-2613.safetensors',
    fileName: 'riichi-4p-H-2613.safetensors',
  },
  'miai-3p-2613': {
    url: 'https://github.com/nanomena/mikiri/releases/download/v2613/riichi-3p-2613.safetensors',
    fileName: 'riichi-3p-2613.safetensors',
  },
  'pxr-4p-7m-v1.2': {
    url: 'https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt',
    fileName: 'pxr_7M_v1.2.pt',
  },
};

export async function onRequestGet(context: { request: Request }): Promise<Response> {
  const url = new URL(context.request.url);
  const id = url.searchParams.get('id') || '';
  const entry = ALLOWED_MODELS[id];

  if (!entry) {
    return new Response(JSON.stringify({ ok: false, error: 'Unknown model id' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const upstream = await fetch(entry.url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'paipu-review-model-proxy/1.0',
    },
  });

  if (!upstream.ok || !upstream.body) {
    return new Response(
      JSON.stringify({ ok: false, error: `Upstream returned ${upstream.status}` }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      },
    );
  }

  const headers = new Headers();
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Content-Disposition', `attachment; filename="${entry.fileName}"`);
  const len = upstream.headers.get('content-length');
  if (len) headers.set('Content-Length', len);
  headers.set('Cache-Control', 'public, max-age=86400');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');

  return new Response(upstream.body, {
    status: 200,
    headers,
  });
}
