/**
 * Bridge connecting holo-tracker's `public/portal/viewer.js` to our 100% browser-local
 * review data, OPFS model vault, and local What-If engines (Epsilon-Prism & Miai).
 */

import { runMiaiWhatIf } from '../engines/miaiRunner.ts';
import { runPrismWhatIf } from '../engines/prismRunner.ts';
import { summarizeReviewSeats } from '../engines/summary.ts';
import type { ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import { listStoredModels, loadModelBytes } from '../storage/modelVault.ts';

declare global {
  interface Window {
    HoloPortal?: {
      i18n?: unknown;
      ai?: Record<string, unknown>;
      viewer?: {
        createViewerModule: (ctx: Record<string, unknown>) => {
          loadReviewViewer: (paipuId: string, opts?: Record<string, unknown>) => Promise<void>;
          detachKeyHandler?: () => void;
        };
      };
    };
  }
}

interface ActiveViewerSession {
  review: ReviewResultV1;
  modelMeta?: StoredModelMeta;
  miaiBot?: string;
  companions: Map<string, ReviewResultV1>;
}

let activeSession: ActiveViewerSession | null = null;
let fetchInstalled = false;
let currentViewerInstance: {
  loadReviewViewer: (paipuId: string, opts?: Record<string, unknown>) => Promise<void>;
  detachKeyHandler?: () => void;
} | null = null;

function hydrateReviewForViewer(rev: ReviewResultV1, availableModels: string[]): Record<string, unknown> {
  const summaries = rev.seat_summaries ?? summarizeReviewSeats(rev);
  const seats = (rev.seats || []).map((s, idx) => {
    const sid = s.seat_id ?? idx;
    const sum = summaries[sid];
    const name = s.nickname || `Player ${idx + 1}`;
    return {
      ...s,
      seat_id: sid,
      tenhou_seat: s.tenhou_seat ?? sid,
      orig_seat: s.orig_seat ?? sid,
      nickname: name,
      display_name: name,
      decisions: sum?.decisions ?? 0,
      exact_matches: sum?.exact_matches ?? 0,
      top2_matches: sum?.top2_matches ?? 0,
      top3_matches: sum?.top3_matches ?? 0,
      match_rate: sum?.match_rate ?? null,
      top2_rate: sum?.top2_rate ?? null,
      top3_rate: sum?.top3_rate ?? null,
      bad_moves: sum?.bad_moves ?? 0,
      major_blunders: sum?.major_blunders ?? 0,
      critical_blunders: sum?.critical_blunders ?? 0,
      bad_move_rate: sum?.bad_move_rate ?? null,
      major_blunder_rate: sum?.major_blunder_rate ?? null,
      critical_blunder_rate: sum?.critical_blunder_rate ?? null,
      avg_ev_loss: sum?.avg_ev_loss ?? null,
      avg_norm_loss: sum?.avg_norm_loss ?? null,
      max_ev_loss: sum?.max_ev_loss ?? 0,
      rating: sum?.rating ?? null,
      grade: sum?.grade ?? null,
      grade_index: sum?.grade_index ?? null,
    };
  });

  return {
    ...rev,
    available_models: availableModels,
    seats,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function resolveModelForWhatIf(
  session: ActiveViewerSession,
  requestedModelVersion: string,
): Promise<{ meta: StoredModelMeta; bot?: string } | null> {
  if (session.modelMeta) {
    return { meta: session.modelMeta, bot: session.miaiBot };
  }
  const all = await listStoredModels();
  const mode = session.review.mode;
  const mvLow = requestedModelVersion.toLowerCase();
  if (mvLow.includes('miai')) {
    const isH = mvLow.includes('-h');
    const bot = mvLow.endsWith('-a')
      ? 'A'
      : mvLow.endsWith('-c')
        ? 'C'
        : mvLow.endsWith('-h')
          ? 'H'
          : 'B';
    const m = all.find(
      (x) =>
        x.engine === 'miai' &&
        x.mode === mode &&
        (isH ? (x.bots || []).includes('H') : !(x.bots || []).includes('H') || (x.bots || []).includes(bot)),
    );
    if (m) return { meta: m, bot };
  }
  const p = all.find((x) => x.engine === 'prism' && x.mode === mode);
  if (p) return { meta: p };
  const anyMiai = all.find((x) => x.engine === 'miai' && x.mode === mode);
  if (anyMiai) return { meta: anyMiai, bot: anyMiai.bots?.[0] ?? 'B' };
  return null;
}

export function installLocalReviewInterceptor(): void {
  if (fetchInstalled) return;
  fetchInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    // Intercept holo-tracker's analytics / review / whatif endpoints cleanly in browser
    if (urlStr.includes('/api/portal/reviews/view')) {
      return jsonResponse({ ok: true });
    }
    if (urlStr.includes('/api/portal/quiz/like')) {
      return jsonResponse({ ok: true, likes: 1 });
    }

    const whatIfMatch = /\/api\/portal\/reviews\/([^/?#]+)\/whatif/.exec(urlStr);
    if (whatIfMatch) {
      if (!activeSession) {
        return jsonResponse({ ok: false, error: '활성화된 로컬 복기 세션이 없습니다.' }, 404);
      }
      try {
        const body = JSON.parse(String(init?.body || '{}')) as {
          round_idx: number;
          step_idx: number;
          seat: number;
          edits?: Record<string, unknown>;
          old_tile?: string;
          new_tile?: string;
          model_version?: string;
        };
        const rnd = activeSession.review.rounds?.[body.round_idx];
        if (!rnd) {
          return jsonResponse({ ok: false, error: '국 데이터를 찾을 수 없습니다.' }, 400);
        }
        const reqMv = String(body.model_version || activeSession.review.model_version || '');
        const resolved = await resolveModelForWhatIf(activeSession, reqMv);
        if (!resolved) {
          return jsonResponse(
            {
              ok: false,
              error: `브라우저 저장소에서 ${activeSession.review.mode.toUpperCase()} 로컬 모델을 찾을 수 없습니다. [로컬 모델] 탭에서 모델을 등록해 주세요.`,
            },
            400,
          );
        }
        const bytes = await loadModelBytes(resolved.meta.id);
        const wiReq = {
          events: rnd.events,
          seat: Number(body.seat ?? 0),
          step_idx: Number(body.step_idx ?? 1),
          model_version: reqMv || resolved.meta.version,
          mode: activeSession.review.mode,
          round_type: activeSession.review.round_type,
          edits: body.edits,
          old_tile: body.old_tile,
          new_tile: body.new_tile,
        };
        const res =
          resolved.meta.engine === 'miai'
            ? await runMiaiWhatIf(wiReq, bytes, resolved.bot ?? 'B')
            : await runPrismWhatIf(wiReq, resolved.meta.modelJson ?? {}, bytes);
        return jsonResponse(res);
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          400,
        );
      }
    }

    const reviewMatch = /\/api\/portal\/reviews\/([^/?#]+)/.exec(urlStr);
    if (reviewMatch && activeSession) {
      const parsedUrl = new URL(urlStr, window.location.origin);
      const reqModel = parsedUrl.searchParams.get('model') || '';
      const targetRev =
        (reqModel && activeSession.companions.get(reqModel)) || activeSession.review;
      const avail = Array.from(
        new Set([
          activeSession.review.model_version,
          ...Array.from(activeSession.companions.keys()),
        ]),
      );
      const stored = await listStoredModels();
      const mode = targetRev.mode;
      const hasPrism = stored.some((m) => m.engine === 'prism' && m.mode === mode);
      const hasMiai = stored.some((m) => m.engine === 'miai' && m.mode === mode);

      return jsonResponse({
        ok: true,
        reviewed: true,
        whatif_enabled: false,
        prism_whatif_enabled: hasPrism,
        miai_whatif_enabled: hasMiai,
        extra_whatif_enabled: false,
        optional_models: [],
        bookmarks: [],
        review: hydrateReviewForViewer(targetRev, avail),
      });
    }

    // Intercept missing /portal/tiles/bundle.json cleanly so tiles.js falls back directly to /portal/tiles/*.svg
    if (urlStr.endsWith('/portal/tiles/bundle.json')) {
      return new Response('{}', { status: 404 });
    }

    return nativeFetch(input, init);
  };
}

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtPct(v: unknown): string {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '-';
  return `${Number(v).toFixed(1)}%`;
}

function fmtTime(ts: unknown): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '-';
  const d = new Date(n < 1e12 ? n * 1000 : n);
  return d.toLocaleString();
}

export function detachActiveViewer(): void {
  if (currentViewerInstance?.detachKeyHandler) {
    currentViewerInstance.detachKeyHandler();
  }
  currentViewerInstance = null;
}

export async function mountLocalReviewViewer(args: {
  container: HTMLElement;
  review: ReviewResultV1;
  focusSeat?: number;
  modelMeta?: StoredModelMeta;
  miaiBot?: string;
  companions?: ReviewResultV1[];
  getLang: () => string;
  showToast: (msg: string) => void;
  onBack: () => void;
}): Promise<void> {
  installLocalReviewInterceptor();
  detachActiveViewer();

  const compMap = new Map<string, ReviewResultV1>();
  for (const c of args.companions || []) {
    compMap.set(c.model_version, c);
  }
  activeSession = {
    review: args.review,
    modelMeta: args.modelMeta,
    miaiBot: args.miaiBot,
    companions: compMap,
  };

  // Wait briefly if deferred legacy scripts are still finishing parse
  for (let i = 0; i < 40 && !window.HoloPortal?.viewer; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!window.HoloPortal?.viewer) {
    throw new Error('holo-tracker 복기 뷰어 스크립트를 불러오지 못했습니다.');
  }

  const viewerMod = window.HoloPortal.viewer.createViewerModule({
    root: args.container,
    esc: escHtml,
    fmtPct,
    fmtTime,
    withLangPath: (p: string) => p,
    syncNavControls: () => {},
    bindSpaLinks: () => {},
    showToast: args.showToast,
    goBack: args.onBack,
    getCurrentRoute: () => ({ view: 'review', paipuId: args.review.paipu_id }),
    getCurrentLang: args.getLang,
    openBookmarkModal: () => {
      args.showToast('로컬 복기 모드에서는 상단 [복기 기록]에 자동 저장됩니다.');
    },
  });
  currentViewerInstance = viewerMod;

  // Set query params in URL hash/search so viewer.js picks initial seat/model cleanly
  const seat = args.focusSeat ?? 0;
  try {
    const u = new URL(window.location.href);
    u.searchParams.set('seat', String(seat));
    u.searchParams.set('model', args.review.model_version);
    window.history.replaceState(null, '', u.pathname + u.search + u.hash);
  } catch {
    // ignore
  }

  await viewerMod.loadReviewViewer(args.review.paipu_id, {
    seat,
    model: args.review.model_version,
  });
  document.title = `복기 · ${args.review.source_name || args.review.paipu_id} - paipu-review`;
}
