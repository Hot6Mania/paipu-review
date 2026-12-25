import { defineConfig, type Connect, type Plugin } from 'vite';

const DEV_MODEL_ALLOWLIST: Record<string, { url: string; fileName: string }> = {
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
};

const attachModelProxy: Connect.NextHandleFunction = (req, res, next) => {
  const urlStr = (req as { url?: string }).url;
  if (!urlStr?.startsWith('/api/model-proxy')) {
    next();
    return;
  }
  const u = new URL(urlStr, 'http://localhost');
  const id = u.searchParams.get('id') || '';
  const entry = DEV_MODEL_ALLOWLIST[id];
  const out = res as unknown as {
    statusCode: number;
    setHeader(name: string, value: string): void;
    write(chunk: Uint8Array): boolean;
    end(data?: string): void;
  };
  if (!entry) {
    out.statusCode = 404;
    out.setHeader('Content-Type', 'application/json');
    out.end(JSON.stringify({ ok: false, error: 'Unknown model id' }));
    return;
  }

  fetch(entry.url, { redirect: 'follow' })
    .then(async (upstream) => {
      if (!upstream.ok || !upstream.body) {
        out.statusCode = 502;
        out.end('Upstream error');
        return;
      }
      out.statusCode = 200;
      out.setHeader('Content-Type', 'application/octet-stream');
      out.setHeader('Content-Disposition', `attachment; filename="${entry.fileName}"`);
      const len = upstream.headers.get('content-length');
      if (len) out.setHeader('Content-Length', len);
      out.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      const reader = upstream.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) out.write(value);
      }
      out.end();
    })
    .catch((err: unknown) => {
      out.statusCode = 502;
      out.end(err instanceof Error ? err.message : 'Proxy error');
    });
};

function modelProxyPlugin(): Plugin {
  return {
    name: 'paipu-review-model-proxy',
    configureServer(server) {
      server.middlewares.use(attachModelProxy);
    },
    configurePreviewServer(server) {
      server.middlewares.use(attachModelProxy);
    },
  };
}

function portalCacheBustPlugin(): Plugin {
  const buildVer = Date.now().toString(36);
  return {
    name: 'paipu-review-portal-cache-bust',
    transformIndexHtml(html) {
      return html.replace(
        /((?:href|src)=")(\/portal\/[^"?]+\.(?:js|css))(")/g,
        `$1$2?v=${buildVer}$3`,
      );
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [modelProxyPlugin(), portalCacheBustPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
  },
});
