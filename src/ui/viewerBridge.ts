/**
 * Bridge connecting holo-tracker's `public/portal/viewer.js` to our 100% browser-local
 * review data, OPFS model vault, multi-model comparison, and local What-If engines.
 */

import { runMiaiReview, runMiaiWhatIf } from '../engines/miaiRunner.ts';
import { runPrismReview, runPrismWhatIf } from '../engines/prismRunner.ts';
import { runPxrReview, runPxrWhatIf } from '../engines/pxrRunner.ts';
import { runCustomOnnxReview, runCustomOnnxWhatIf } from '../engines/customOnnxRunner.ts';
import { summarizeReviewSeats } from '../engines/summary.ts';
import type { GameMode, ReviewResultV1, StoredModelMeta } from '../engines/types.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';
import { readStoredBookmarks, saveStoredBookmarks, type StoredBookmark } from '../storage/bookmarks.ts';
import { isIndex, isObject, isShortText, safeJsonParse, validBookmark } from '../parsers/sanitize.ts';
import { inferPaipuShareLink } from '../parsers/mjai.ts';
import { listStoredModels, loadModelBytes } from '../storage/modelVault.ts';
import { saveReviewToLibrary } from '../storage/reviewLibrary.ts';
import {
  openNanikiruShareModal,
  type NanikiruSnapshot,
  type NanikiruViewMode,
} from './nanikiruShare.ts';
import { getSavedLang, translateText } from './i18n.ts';

declare global {
  interface Window {
    HoloPortal?: {
      i18n?: unknown;
      ai?: Record<string, unknown>;
      viewer?: {
        createViewerModule: (ctx: Record<string, unknown>) => {
          loadReviewViewer: (
            paipuId: string,
            prefetchedData?: Record<string, unknown> | null,
            opts?: Record<string, unknown> | null,
          ) => Promise<void>;
          detachKeyHandler?: () => void;
        };
      };
    };
  }
}

interface ActiveViewerSession {
  review: ReviewResultV1;
  companions: Map<string, ReviewResultV1>;
  runningModels: Set<string>;
  onLibraryChanged?: () => void;
  showToast?: (msg: string) => void;
}

let activeSession: ActiveViewerSession | null = null;
let fetchInstalled = false;
let whatifSerialQueue: Promise<unknown> = Promise.resolve();
let currentViewerInstance: {
  loadReviewViewer: (
    paipuId: string,
    prefetchedData?: Record<string, unknown> | null,
    opts?: Record<string, unknown> | null,
  ) => Promise<void>;
  detachKeyHandler?: () => void;
} | null = null;

function miaiVersionId(mode: GameMode, bot: string): string {
  const b = bot.toLowerCase();
  return mode === '3p' ? `miai-3p-${b}` : `miai-${b}`;
}

function hydrateReviewForViewer(rev: ReviewResultV1, availableModels: string[]): Record<string, unknown> {
  const hasDecisions = Array.isArray(rev.rounds) && rev.rounds.some((r) => (r.decisions?.length ?? 0) > 0);
  const summaries = hasDecisions
    ? summarizeReviewSeats(rev, { forceReclassify: true })
    : (rev.seat_summaries ?? summarizeReviewSeats(rev));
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
    paipu_url: rev.paipu_url || inferPaipuShareLink(rev.source_name || rev.paipu_id),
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

function allSessionModels(session: ActiveViewerSession): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (mv: string) => {
    const low = mv.trim().toLowerCase();
    if (!low || seen.has(low)) return;
    seen.add(low);
    out.push(mv);
  };
  push(session.review.model_version);
  for (const k of session.companions.keys()) push(k);
  return out;
}

function findSessionReviewByModel(session: ActiveViewerSession, reqModel: string): ReviewResultV1 {
  const want = reqModel.trim().toLowerCase();
  if (!want) return session.review;
  if (session.review.model_version.toLowerCase() === want) return session.review;
  for (const [k, rev] of session.companions.entries()) {
    if (k.toLowerCase() === want || rev.model_version.toLowerCase() === want) {
      return rev;
    }
  }
  return session.review;
}

async function resolveStoredModelByVersion(
  mode: GameMode,
  requestedModelVersion: string,
): Promise<{ meta: StoredModelMeta; bot?: string; version: string } | null> {
  const all = await listStoredModels();
  const mvLow = requestedModelVersion.trim().toLowerCase();

  if (mvLow.includes('miai')) {
    const bot = mvLow.endsWith('-a')
      ? 'A'
      : mvLow.endsWith('-c')
        ? 'C'
        : mvLow.endsWith('-h')
          ? 'H'
          : 'B';
    const isH = bot === 'H';
    const m = all.find(
      (x) =>
        x.engine === 'miai' &&
        x.mode === mode &&
        (isH ? (x.bots || []).includes('H') : (x.bots || ['B', 'A', 'C']).includes(bot)),
    );
    if (m) return { meta: m, bot, version: miaiVersionId(mode, bot) };
  }

  if (mvLow.startsWith('pxr')) {
    const exactPxr = all.find(
      (x) => x.engine === 'pxr' && x.mode === mode && x.version.toLowerCase() === mvLow,
    );
    if (exactPxr) return { meta: exactPxr, version: exactPxr.version };
    const anyPxr = all.find((x) => x.engine === 'pxr' && x.mode === mode);
    if (anyPxr) return { meta: anyPxr, version: anyPxr.version };
  }

  const exactCustom = all.find(
    (x) => x.engine === 'custom' && x.mode === mode && x.version.toLowerCase() === mvLow,
  );
  if (exactCustom) return { meta: exactCustom, version: exactCustom.version };

  const exactPrism = all.find(
    (x) => x.engine === 'prism' && x.mode === mode && x.version.toLowerCase() === mvLow,
  );
  if (exactPrism) return { meta: exactPrism, version: exactPrism.version };

  const anyPrism = all.find((x) => x.engine === 'prism' && x.mode === mode);
  if (!mvLow.includes('miai') && !mvLow.startsWith('pxr') && !mvLow.startsWith('custom-') && anyPrism) {
    return { meta: anyPrism, version: anyPrism.version };
  }

  const anyMiai = all.find((x) => x.engine === 'miai' && x.mode === mode);
  if (anyMiai) {
    const bot = anyMiai.bots?.[0] ?? 'B';
    return { meta: anyMiai, bot, version: miaiVersionId(mode, bot) };
  }
  return null;
}

function buildOptionalModelsList(
  session: ActiveViewerSession,
  stored: StoredModelMeta[],
): Array<Record<string, unknown>> {
  const mode = session.review.mode;
  const doneSet = new Set(allSessionModels(session).map((m) => m.toLowerCase()));
  const seen = new Set<string>();
  const opts: Array<Record<string, unknown>> = [];

  for (const m of stored) {
    if (m.mode !== mode) continue;
    if (m.engine === 'prism') {
      const id = m.version;
      const low = id.toLowerCase();
      if (seen.has(low) || doneSet.has(low)) continue;
      seen.add(low);
      const label =
        low === 'epsilon-prism-v4-balance'
          ? 'Prism v4 B'
          : low === 'epsilon-prism-v4-attack'
            ? 'Prism v4 A'
            : low === 'epsilon-prism-v4-defence'
              ? 'Prism v4 D'
              : mode === '3p'
                ? 'Prism 3P'
                : 'Prism v760';
      opts.push({
        id,
        label,
        status: session.runningModels.has(low) ? 'running' : 'not_queued',
        enabled: true,
      });
    } else if (m.engine === 'pxr') {
      const id = m.version;
      const low = id.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      opts.push({
        id,
        label: 'PxR 7M',
        status: doneSet.has(low) ? 'done' : session.runningModels.has(low) ? 'running' : 'not_queued',
        enabled: true,
      });
    } else if (m.engine === 'custom') {
      const id = m.version;
      const low = id.toLowerCase();
      if (seen.has(low)) continue;
      seen.add(low);
      opts.push({
        id,
        label: m.label || id.replace(/^custom-/i, ''),
        status: doneSet.has(low) ? 'done' : session.runningModels.has(low) ? 'running' : 'not_queued',
        enabled: true,
      });
    } else {
      const bots = m.bots?.length ? m.bots : ['B', 'A', 'C'];
      for (const b of bots) {
        const id = miaiVersionId(mode, b);
        const low = id.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        opts.push({
          id,
          label: mode === '3p' ? `Miai 3P ${b}` : `Miai ${b}`,
          status: doneSet.has(low) ? 'done' : session.runningModels.has(low) ? 'running' : 'not_queued',
          enabled: true,
        });
      }
    }
  }
  return opts;
}

function reviewToParsedPaipu(rev: ReviewResultV1): ParsedPaipu {
  return {
    paipu_id: rev.paipu_id,
    source_name: rev.source_name || rev.paipu_id,
    paipu_url: rev.paipu_url || inferPaipuShareLink(rev.source_name || rev.paipu_id),
    mode: rev.mode,
    round_type: rev.round_type,
    seats: rev.seats,
    events: rev.rounds.flatMap((r) => r.events),
    rounds: rev.rounds.map((r) => {
      const { decisions: _omit, ...rest } = r;
      return rest;
    }),
  };
}

function analyzedSeatsFromReview(rev: ReviewResultV1): number[] {
  const s = new Set<number>();
  for (const r of rev.rounds || []) {
    for (const d of r.decisions || []) {
      s.add(Number(d.seat));
    }
  }
  const pnum = rev.mode === '3p' ? 3 : 4;
  return s.size > 0 ? Array.from(s).sort((a, b) => a - b) : Array.from({ length: pnum }, (_, i) => i);
}

export function installLocalReviewInterceptor(): void {
  if (fetchInstalled) return;
  fetchInstalled = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

    const parsedUrl = new URL(urlStr, window.location.origin);
    if (parsedUrl.origin !== window.location.origin) return nativeFetch(input, init);
    const path = parsedUrl.pathname;
    const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();

    // Keep local portal requests independent from the sync and converter endpoints.
    if (method === 'POST' && path === '/api/portal/reviews/view') {
      return jsonResponse({ ok: true });
    }
    if (path === '/api/portal/quiz/like') {
      return jsonResponse({ ok: true, likes: 1 });
    }

    if (!path.startsWith('/api/portal/reviews/')) return nativeFetch(input, init);
    const session = activeSession;
    const route = /^\/api\/portal\/reviews\/([^/]+)(?:\/(reanalyze-miai|request|whatif))?$/.exec(path);
    const decodedRouteId = route
      ? (() => {
          try {
            return decodeURIComponent(route[1]);
          } catch {
            return route[1];
          }
        })()
      : '';
    if (!session || !route || decodedRouteId !== session.review.paipu_id) {
      return jsonResponse({ ok: false, error: '활성화된 로컬 복기 세션이 없습니다.' }, 404);
    }
    const action = route[2];
    if (method !== (action ? 'POST' : 'GET')) return jsonResponse({ ok: false }, 405);
    const players = session.review.mode === '3p' ? 3 : 4;
    const readBody = () => {
      if (typeof init?.body !== 'string' || init.body.length > 128 * 1024) throw new Error('복기 요청 크기 오류');
      const value = safeJsonParse(init.body);
      if (!isObject(value) || !isShortText(value.model_version ?? '', 80) ||
          (value.seat != null && !isIndex(value.seat, players))) throw new Error('복기 요청 형식 오류');
      return value;
    };

    if (action === 'reanalyze-miai') {
      try {
        const body = readBody();
        const reqMv = String(body.model_version || session.review.model_version || '').trim();
        const resolved = await resolveStoredModelByVersion(session.review.mode, reqMv);
        if (!resolved || resolved.meta.engine !== 'miai') {
          return jsonResponse(
            { ok: false, error: '브라우저 저장소에 해당 Miai 로컬 모델이 없습니다.' },
            400,
          );
        }
        const paipu = reviewToParsedPaipu(session.review);
        const seatsToAnalyze = analyzedSeatsFromReview(session.review);
        const bytes = await loadModelBytes(resolved.meta.id);
        const newRev = await runMiaiReview({
          paipu,
          modelId: resolved.meta.id,
          modelBytes: bytes,
          bot: resolved.bot ?? 'B',
          modelVersion: resolved.version,
          seatsToAnalyze,
        });
        await saveReviewToLibrary(newRev, {
          focusSeat: typeof body.seat === 'number' ? body.seat : seatsToAnalyze[0] ?? 0,
          sourceName: session.review.source_name,
        });
        if (session.review.model_version.toLowerCase() === newRev.model_version.toLowerCase()) {
          session.review = newRev;
        } else {
          session.companions.set(newRev.model_version, newRev);
        }
        session.onLibraryChanged?.();
        const avail = allSessionModels(session);
        return jsonResponse({
          ok: true,
          review: hydrateReviewForViewer(newRev, avail),
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          400,
        );
      }
    }

    // Intercept in-viewer "+ 추가 모델" request and execute locally in browser worker!
    if (action === 'request') {
      try {
        const body = readBody();
        const reqMv = String(body.model_version || '').trim();
        const low = reqMv.toLowerCase();

        if (allSessionModels(session).some((m) => m.toLowerCase() === low)) {
          const stored = await listStoredModels();
          return jsonResponse({
            ok: true,
            status: 'done',
            already_reviewed: true,
            available_models: allSessionModels(session),
            optional_models: buildOptionalModelsList(session, stored),
          });
        }

        const resolved = await resolveStoredModelByVersion(session.review.mode, reqMv);
        if (!resolved) {
          return jsonResponse(
            { ok: false, error: '해당 로컬 모델이 브라우저 저장소에 등록되어 있지 않습니다.' },
            400,
          );
        }

        session.runningModels.add(resolved.version.toLowerCase());
        session.showToast?.(`${resolved.version} 로컬 분석을 시작합니다…`);

        const paipu = reviewToParsedPaipu(session.review);
        const seatsToAnalyze = analyzedSeatsFromReview(session.review);
        const bytes = await loadModelBytes(resolved.meta.id);

        void (async () => {
          try {
            const newRev =
              resolved.meta.engine === 'miai'
                ? await runMiaiReview({
                    paipu,
                    modelId: resolved.meta.id,
                    modelBytes: bytes,
                    bot: resolved.bot ?? 'B',
                    modelVersion: resolved.version,
                    seatsToAnalyze,
                  })
                : resolved.meta.engine === 'pxr'
                  ? await runPxrReview({
                      paipu,
                      ptBytes: bytes,
                      modelVersion: resolved.version,
                      seatsToAnalyze,
                    })
                  : resolved.meta.engine === 'custom'
                    ? await runCustomOnnxReview({
                        paipu,
                        modelId: resolved.meta.id,
                        onnxBytes: bytes,
                        modelVersion: resolved.version,
                        modelMode: resolved.meta.mode,
                        temperature: resolved.meta.temperature,
                        seatsToAnalyze,
                      })
                    : await runPrismReview({
                      paipu,
                      modelJson: resolved.meta.modelJson ?? {},
                      weightsBytes: bytes,
                      modelVersion: resolved.version,
                      seatsToAnalyze,
                    });
            await saveReviewToLibrary(newRev, { sourceName: session.review.source_name });
            session.companions.set(newRev.model_version, newRev);
            session.onLibraryChanged?.();
          } catch (err) {
            session.showToast?.(err instanceof Error ? err.message : String(err));
          } finally {
            session.runningModels.delete(resolved.version.toLowerCase());
          }
        })();

        const stored = await listStoredModels();
        return jsonResponse({
          ok: true,
          status: 'running',
          available_models: allSessionModels(session),
          optional_models: buildOptionalModelsList(session, stored),
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          400,
        );
      }
    }

    // Intercept local What-If board edit evaluation
    if (action === 'whatif') {
      try {
        const body = readBody() as {
          round_idx: number;
          step_idx: number;
          seat: number;
          edits?: Record<string, unknown>;
          old_tile?: string;
          new_tile?: string;
          model_version?: string;
        };
        const rnd = isIndex(body.round_idx, session.review.rounds.length) ? session.review.rounds[body.round_idx] : null;
        if (!rnd || !isIndex(body.seat, players) || !isIndex(body.step_idx, rnd.events.length + 1)) {
          return jsonResponse({ ok: false, error: '국 데이터를 찾을 수 없습니다.' }, 400);
        }
        const reqMv = String(body.model_version || session.review.model_version || '');
        const resolved = await resolveStoredModelByVersion(session.review.mode, reqMv);
        if (!resolved) {
          return jsonResponse(
            {
              ok: false,
              error: `브라우저 저장소에서 ${session.review.mode.toUpperCase()} 로컬 모델을 찾을 수 없습니다.`,
            },
            400,
          );
        }
        const runLockedWhatIf = async () => {
          const bytes = await loadModelBytes(resolved.meta.id);
          const wiReq = {
            events: rnd.events,
            seat: Number(body.seat ?? 0),
            step_idx: Number(body.step_idx ?? 1),
            model_version: resolved.version,
            mode: session.review.mode,
            round_type: session.review.round_type,
            edits: body.edits,
            old_tile: body.old_tile,
            new_tile: body.new_tile,
          };
          return resolved.meta.engine === 'miai'
            ? await runMiaiWhatIf(wiReq, bytes, resolved.bot ?? 'B', resolved.meta.id)
            : resolved.meta.engine === 'pxr'
              ? await runPxrWhatIf(wiReq, bytes)
              : resolved.meta.engine === 'custom'
                ? await runCustomOnnxWhatIf(wiReq, bytes, resolved.meta.id, resolved.meta.temperature)
                : await runPrismWhatIf(wiReq, resolved.meta.modelJson ?? {}, bytes);
        };
        const nextPromise = whatifSerialQueue.then(runLockedWhatIf, runLockedWhatIf);
        whatifSerialQueue = nextPromise.catch(() => undefined);
        const res = await nextPromise;
        return jsonResponse(res);
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          400,
        );
      }
    }

    // Intercept review data fetch (primary + companion model comparison)
    {
      const reqModel = (parsedUrl.searchParams.get('model') || '').trim();
      const stored = await listStoredModels();
      const avail = allSessionModels(session);
      const optionalModels = buildOptionalModelsList(session, stored);

      // If polling a running extra model that hasn't finished yet, report not yet reviewed
      if (reqModel && session.runningModels.has(reqModel.toLowerCase())) {
        return jsonResponse({
          ok: true,
          reviewed: false,
          requested_model: reqModel,
          available_models: avail,
          optional_models: optionalModels,
          game_meta: { mode: session.review.mode },
          job_status: { phase: 'processing' },
        });
      }

      const targetRev = findSessionReviewByModel(session, reqModel);
      const mode = targetRev.mode;
      const hasPrism = stored.some((m) => m.engine === 'prism' && m.mode === mode);
      const hasMiai = stored.some((m) => m.engine === 'miai' && m.mode === mode);
      const hasPxr = stored.some((m) => (m.engine === 'pxr' || m.engine === 'custom') && m.mode === mode);

      return jsonResponse({
        ok: true,
        reviewed: true,
        whatif_enabled: false,
        prism_whatif_enabled: hasPrism,
        miai_whatif_enabled: hasMiai,
        extra_whatif_enabled: hasPxr,
        optional_models: optionalModels,
        bookmarks: [],
        review: hydrateReviewForViewer(targetRev, avail),
      });
    }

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
  const locale = getSavedLang() === 'zh-tw' ? 'zh-TW' : getSavedLang() === 'ja' ? 'ja-JP' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

export function toggleLocalBookmark(payload: Record<string, unknown>): 'saved' | 'removed' | 'error' {
  const paipuId = String(payload.paipu_id || '');
  const roundIdx = Number(payload.round_idx ?? 0);
  const stepIdx = Number(payload.step_idx ?? 0);
  const seatId = Number(payload.seat_id ?? 0);
  if (!paipuId) return 'error';

  let list: StoredBookmark[];
  try {
    list = readStoredBookmarks();
  } catch {
    return 'error';
  }

  const idx = list.findIndex(
    (b) =>
      b &&
      b.scope !== 'game' &&
      b.paipu_id === paipuId &&
      Number(b.round_idx) === roundIdx &&
      Number(b.step_idx) === stepIdx &&
      Number(b.seat_id) === seatId,
  );

  let saved: boolean;
  if (idx >= 0) {
    list.splice(idx, 1);
    saved = false;
  } else {
    const item: StoredBookmark = {
      id: `bm_${paipuId}_${roundIdx}_${stepIdx}_${seatId}_${Date.now()}`,
      scope: String(payload.scope || 'moment'),
      paipu_id: paipuId,
      mode: String(payload.mode || '4p'),
      seat_id: seatId,
      round_idx: roundIdx,
      step_idx: stepIdx,
      title: String(payload.title || payload.default_title || paipuId),
      snapshot:
        payload.snapshot && typeof payload.snapshot === 'object'
          ? (payload.snapshot as Record<string, unknown>)
          : undefined,
      created_at: Date.now(),
    };
    if (list.length >= 10_000 || !validBookmark(item)) return 'error';
    list.unshift(item);
    saved = true;
  }

  try {
    saveStoredBookmarks(list, 'local');
  } catch {
    return 'error';
  }
  return saved ? 'saved' : 'removed';
}

export function clearViewerUrlParams(): void {
  try {
    const u = new URL(window.location.href);
    let changed = false;
    for (const k of ['review', 'seat', 'round', 'step', 'model']) {
      if (u.searchParams.has(k)) {
        u.searchParams.delete(k);
        changed = true;
      }
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
    }
  } catch {
    // ignore
  }
}

export function detachActiveViewer(): void {
  if (currentViewerInstance?.detachKeyHandler) {
    currentViewerInstance.detachKeyHandler();
  }
  currentViewerInstance = null;
  activeSession = null;
}

export async function mountLocalReviewViewer(args: {
  container: HTMLElement;
  review: ReviewResultV1;
  focusSeat?: number;
  roundIdx?: number;
  stepIdx?: number;
  companions?: ReviewResultV1[];
  embedQuiz?: boolean;
  pushHistory?: boolean;
  historyState?: Record<string, unknown>;
  quizStreak?: number;
  onAnswer?: (gradeRes: { verdict?: string }) => { streak: number; prevStreak: number } | void;
  onNext?: () => void;
  onPrev?: () => void;
  onSkip?: () => void;
  getLang: () => string;
  showToast: (msg: string) => void;
  onBack: () => void;
  onLibraryChanged?: () => void;
}): Promise<void> {
  installLocalReviewInterceptor();
  detachActiveViewer();

  const compMap = new Map<string, ReviewResultV1>();
  for (const c of args.companions || []) {
    compMap.set(c.model_version, c);
  }
  activeSession = {
    review: args.review,
    companions: compMap,
    runningModels: new Set(),
    onLibraryChanged: args.onLibraryChanged,
    showToast: args.showToast,
  };

  for (let i = 0; i < 40 && !window.HoloPortal?.viewer; i++) {
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!window.HoloPortal?.viewer) {
    throw new Error('복기 뷰어 스크립트를 불러오지 못했습니다.');
  }

  const viewerMod = window.HoloPortal.viewer.createViewerModule({
    root: args.container,
    localOnly: true,
    esc: escHtml,
    fmtPct,
    fmtTime,
    withLangPath: (p: string) => p,
    syncNavControls: () => {},
    bindSpaLinks: () => {},
    showToast: args.showToast,
    goBack: args.onBack,
    getCurrentRoute: () => ({ view: args.embedQuiz ? 'quiz' : 'review', paipuId: args.review.paipu_id }),
    getCurrentLang: args.getLang,
    openNanikiruShare: (
      snap: NanikiruSnapshot,
      opts?: { initialMode?: NanikiruViewMode },
    ) => {
      openNanikiruShareModal(snap, {
        initialMode: opts?.initialMode,
        showToast: args.showToast,
      });
    },
    openBookmarkModal: (bmPayload?: Record<string, unknown>) => {
      if (!bmPayload || !bmPayload.paipu_id) {
        args.showToast('북마크할 국면 정보가 없습니다.');
        return;
      }
      const result = toggleLocalBookmark(bmPayload);
      if (result === 'error') {
        args.showToast('북마크를 변경하지 못했습니다. 저장 공간과 북마크 형식을 확인해 주세요.');
        return;
      }
      args.onLibraryChanged?.();
      if (result === 'saved') {
        args.showToast('★ 북마크 저장됨 · 퀴즈 [북마크 문제]에서 바로 복습할 수 있습니다.');
      } else {
        args.showToast('북마크가 해제되었습니다.');
      }
    },
  });
  currentViewerInstance = viewerMod;

  const seat = args.focusSeat ?? 0;

  if (!args.embedQuiz) {
    try {
      const u = new URL(window.location.href);
      u.pathname = '/viewer';
      u.hash = '';
      u.searchParams.set('review', args.review.paipu_id);
      u.searchParams.set('seat', String(seat));
      u.searchParams.set('model', args.review.model_version);
      if (args.roundIdx !== undefined && args.roundIdx >= 0) {
        u.searchParams.set('round', String(args.roundIdx));
      } else {
        u.searchParams.delete('round');
      }
      if (args.stepIdx !== undefined && args.stepIdx >= 0) {
        u.searchParams.set('step', String(args.stepIdx));
      } else {
        u.searchParams.delete('step');
      }
      const nextUrl = u.pathname + u.search;
      const nextState = args.historyState ?? { view: 'viewer' };
      if (args.pushHistory) {
        window.history.pushState(nextState, '', nextUrl);
      } else {
        window.history.replaceState(nextState, '', nextUrl);
      }
    } catch {
      // ignore
    }
  }

  const loadOpts: Record<string, unknown> = {
    mountEl: args.container,
  };
  if (args.embedQuiz) {
    loadOpts.embedQuiz = true;
    loadOpts.seat = seat;
    loadOpts.roundIdx = args.roundIdx ?? 0;
    loadOpts.stepIdx = args.stepIdx ?? 0;
    loadOpts.modelVersion = args.review.model_version;
    loadOpts.quizStreak = args.quizStreak ?? 0;
    if (args.onAnswer) loadOpts.onAnswer = args.onAnswer;
    if (args.onNext) loadOpts.onNext = args.onNext;
    if (args.onPrev) loadOpts.onPrev = args.onPrev;
    if (args.onSkip) loadOpts.onSkip = args.onSkip;
  }

  await viewerMod.loadReviewViewer(args.review.paipu_id, null, loadOpts);
  if (!args.embedQuiz) {
    document.title = `${translateText('복기', getSavedLang())} · ${args.review.source_name || args.review.paipu_id} - paipu-review`;
  }
}
