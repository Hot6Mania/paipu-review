/**
 * Cloudflare Pages Function: strict allowlist streaming proxy for official
 * open-source mahjong AI GitHub release assets (Epsilon-Prism, Miai/Mikiri, PxR, Mahjong-YOLO).
 *
 * Security model:
 *  - Supports exact catalog `?id=...` AND strictly allowlisted `?repo=&tag=&file=`
 *    for the 4 vetted public open-source repositories so users can fetch past/future
 *    releases (e.g. `mikiri v2612`, `pxr_7M_v1.1.pt`) without turning this endpoint
 *    into an open proxy / SSRF vector.
 */

const ALLOWED_MODELS: Record<string, { url: string; fileName: string }> = {
  'prism-4p-v4-balance': {
    url: 'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-balance.zip',
    fileName: 'epsilon-prism-v4.0-balance.zip',
  },
  'prism-4p-v4-attack': {
    url: 'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-attack.zip',
    fileName: 'epsilon-prism-v4.0-attack.zip',
  },
  'prism-4p-v4-defence': {
    url: 'https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-4p-v4.0/epsilon-prism-v4.0-defence.zip',
    fileName: 'epsilon-prism-v4.0-defence.zip',
  },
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
  'vision-yolo26n': {
    url: 'https://raw.githubusercontent.com/nikmomo/Mahjong-YOLO/main/models/nano/mahjong-yolo26n.onnx',
    fileName: 'mahjong-yolo26n.onnx',
  },
};

const ALLOWED_REPOS: Record<string, string> = {
  'koutachan/epsilon': 'KoutaChan/Epsilon',
  'nanomena/mikiri': 'nanomena/mikiri',
  'shintarominami/pxr-mahjong': 'ShintaroMinami/pxr-mahjong',
  'nikmomo/mahjong-yolo': 'nikmomo/Mahjong-YOLO',
};

const TAG_RE = /^[A-Za-z0-9._+-]{1,128}$/;
const FILE_RE = /^[A-Za-z0-9._-]{1,160}\.(?:safetensors|mikiri|zip|pt|pth|onnx)$/i;

const DOWNLOAD_HOSTS = new Set([
  'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com',
  'github-releases.githubusercontent.com', 'raw.githubusercontent.com',
]);
const MAX_BYTES = 256 * 1024 * 1024;

function failure(status: number, error: string): Response {
  return Response.json({ ok: false, error }, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

export function resolveProxyTarget(searchParams: URLSearchParams): { url: string; fileName: string } | null {
  const ids = searchParams.getAll('id');
  if (ids.length === 1 && Object.hasOwn(ALLOWED_MODELS, ids[0])) {
    return ALLOWED_MODELS[ids[0]];
  }
  if (ids.length > 0) return null;

  const repos = searchParams.getAll('repo');
  const tags = searchParams.getAll('tag');
  const files = searchParams.getAll('file');
  if (repos.length !== 1 || tags.length !== 1 || files.length !== 1) return null;

  const canonicalRepo = ALLOWED_REPOS[repos[0].trim().toLowerCase()];
  const tag = tags[0].trim();
  const fileName = files[0].trim();
  if (!canonicalRepo || !TAG_RE.test(tag) || !FILE_RE.test(fileName) || fileName.includes('..') || tag.includes('..')) {
    return null;
  }
  return {
    url: `https://github.com/${canonicalRepo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(fileName)}`,
    fileName,
  };
}

async function fetchModel(url: string, signal: AbortSignal): Promise<Response> {
  let next = new URL(url);
  for (let hop = 0; hop <= 5; hop++) {
    if (
      next.protocol !== 'https:' ||
      !DOWNLOAD_HOSTS.has(next.hostname) ||
      next.port ||
      next.username ||
      next.password ||
      next.hash
    ) {
      break;
    }
    const res = await fetch(next.href, {
      redirect: 'manual',
      signal,
      headers: { 'User-Agent': 'paipu-review-model-proxy/1.0', 'Accept-Encoding': 'identity' },
    });
    if (res.status === 200 && res.body) return res;
    await res.body?.cancel();
    const location = res.headers.get('location');
    if (!location || ![301, 302, 303, 307, 308].includes(res.status)) break;
    next = new URL(location, next);
  }
  throw new Error('Model fetch failed');
}

// Headers may already be committed when the stream fails. Abort instead of sending a partial model.
export function limitedBody(body: ReadableStream<Uint8Array>, expected: number | null, max = MAX_BYTES) {
  const reader = body.getReader();
  let count = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          if (!count || (expected !== null && count !== expected)) throw new Error('Model size mismatch');
          controller.close();
          return;
        }
        count += value.byteLength;
        if (count > max || (expected !== null && count > expected)) throw new Error('Model too large');
        controller.enqueue(value);
      } catch {
        controller.error(new Error('Invalid model stream'));
        await reader.cancel().catch(() => {});
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

export async function onRequest({ request }: { request: Request }): Promise<Response> {
  if (request.method !== 'GET') {
    const out = failure(405, 'GET required');
    out.headers.set('Allow', 'GET');
    return out;
  }
  const entry = resolveProxyTarget(new URL(request.url).searchParams);
  if (!entry) {
    return failure(404, 'Unknown or disallowed model target');
  }
  try {
    const upstream = await fetchModel(entry.url, request.signal);
    const raw = upstream.headers.get('content-length');
    const size = raw === null ? null : Number(raw);
    if (
      !upstream.body ||
      (raw !== null && (!/^\d+$/.test(raw) || !size || size > MAX_BYTES)) ||
      /text\/html/i.test(upstream.headers.get('content-type') ?? '')
    ) {
      await upstream.body?.cancel();
      return failure(502, 'Invalid upstream model');
    }
    const headers = new Headers({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${entry.fileName}"`,
      'Cache-Control': 'public, max-age=86400',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    if (size !== null) headers.set('Content-Length', String(size));
    return new Response(limitedBody(upstream.body, size), { headers });
  } catch {
    return failure(502, 'Model service unavailable');
  }
}
