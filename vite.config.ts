import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';

import { onRequest as modelProxy } from './functions/api/model-proxy.ts';

const attachModelProxy: Connect.NextHandleFunction = (req, res, next) => {
  const { url = '', method } = req as { url?: string; method?: string };
  if (url.split('?', 1)[0] !== '/api/model-proxy') return next();
  const out = res as unknown as {
    statusCode: number;
    setHeader(name: string, value: string): void;
    write(chunk: Uint8Array): boolean;
    once(event: string, fn: () => void): void;
    off(event: string, fn: () => void): void;
    end(): void;
    destroy(): void;
  };
  const abort = new AbortController();
  out.once('close', () => abort.abort());
  void modelProxy({ request: new Request(new URL(url, 'http://localhost'), { method, signal: abort.signal }) })
    .then(async (response) => {
      out.statusCode = response.status;
      response.headers.forEach((v, k) => out.setHeader(k, v));
      const reader = response.body?.getReader();
      while (reader && !abort.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!out.write(value)) {
          await new Promise<void>((resolve) => {
            const resume = () => {
              out.off('drain', resume);
              out.off('close', resume);
              resolve();
            };
            out.once('drain', resume);
            out.once('close', resume);
          });
        }
      }
      if (abort.signal.aborted) await reader?.cancel();
      else out.end();
    })
    .catch(() => out.destroy());
};

const STATIC_SUBDIR_RE = /^\/(privacy|terms|support|delete-account)\/?$/;

const attachStaticSubdirIndex: Connect.NextHandleFunction = (req, res, next) => {
  const rawUrl = (req as { url?: string }).url || '';
  const pathname = rawUrl.split('?', 1)[0];
  const m = STATIC_SUBDIR_RE.exec(pathname);
  if (!m) return next();
  const filePath = resolve(process.cwd(), 'public', m[1], 'index.html');
  if (!existsSync(filePath)) return next();
  const out = res as unknown as {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(body?: string | Uint8Array): void;
  };
  out.statusCode = 200;
  out.setHeader('Content-Type', 'text/html; charset=utf-8');
  out.end(readFileSync(filePath));
};

function modelProxyPlugin(): Plugin {
  return {
    name: 'paipu-review-model-proxy',
    configureServer(server) {
      server.middlewares.use(attachStaticSubdirIndex);
      server.middlewares.use(attachModelProxy);
    },
    configurePreviewServer(server) {
      server.middlewares.use(attachStaticSubdirIndex);
      server.middlewares.use(attachModelProxy);
    },
  };
}

const buildVer = Date.now().toString(36);

function portalCacheBustPlugin(): Plugin {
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
  define: { 'import.meta.env.PAIPU_BUILD_ID': JSON.stringify(buildVer) },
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
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
  },
});
