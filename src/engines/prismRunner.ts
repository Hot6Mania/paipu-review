/**
 * Browser-local Epsilon-Prism Review & What-If runner.
 * Orchestrates `prismWorker.ts` (`prism_wasm.wasm`) using user-uploaded
 * `model.json` + `weights.bin` from the OPFS Model Vault.
 */

import { mutateEventsForBoardEdit } from './boardEdit.ts';
import { adaptRoundEventsForEngine, adaptWhatIfPrefix, buildRuleNotesFromAdaptation } from './holoRules.ts';
import { classifySeverity, isDecisionAtOrAfterReviewStart, summarizeReviewSeats } from './summary.ts';
import {
  getDesktopPlatform,
  isDesktopNativeApp,
  isNativeEngineAvailable,
  runNativeAndroidReview,
} from '../native/androidBridge.ts';
import type {
  ReviewCandidate,
  ReviewDecision,
  ReviewProgress,
  ReviewResultV1,
  ReviewRound,
  WhatIfRequest,
  WhatIfResponse,
} from './types.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';

class PrismWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: { json?: string }) => void; reject: (e: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('./prismWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; json?: string; error?: string }>) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve({ json: msg.json });
      else entry.reject(new Error(msg.error || 'Prism worker error'));
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'Prism worker crashed');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  private call(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<{ json?: string }> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (transfer?.length) this.worker.postMessage({ ...payload, id }, transfer);
      else this.worker.postMessage({ ...payload, id });
    });
  }

  async init(modelJson: string, weightsBytes: Uint8Array): Promise<void> {
    const wasmUrl = new URL(`/prism/prism_wasm.wasm?v=${import.meta.env.PAIPU_BUILD_ID}`, window.location.origin).href;
    // Clone buffer so caller's copy remains usable if needed
    const copy = new Uint8Array(weightsBytes);
    await this.call({ kind: 'init', wasmUrl, modelJson, weightsBytes: copy }, [copy.buffer]);
  }

  async evalRound(req: {
    events: unknown[];
    seats: number[];
    east_only: boolean;
    round_no: number;
  }): Promise<ReviewDecision[]> {
    const resp = await this.call({ kind: 'eval_round', reqJson: JSON.stringify(req) });
    return JSON.parse(resp.json || '[]') as ReviewDecision[];
  }

  async evalWhatIf(req: {
    prefix: unknown[];
    seat: number;
    east_only: boolean;
  }): Promise<{
    candidates: ReviewCandidate[];
    tenpai?: number[];
    hand_deal_in?: Record<string, number>;
    hand_danger_points?: Record<string, number>;
  }> {
    const resp = await this.call({ kind: 'eval_whatif', reqJson: JSON.stringify(req) });
    return JSON.parse(resp.json || '{}');
  }

  async close(): Promise<void> {
    try {
      await this.call({ kind: 'close' });
    } catch {
      // ignore
    } finally {
      this.worker.terminate();
    }
  }
}

export interface RunPrismReviewOptions {
  paipu: ParsedPaipu;
  modelId?: string;
  modelJson: Record<string, unknown>;
  weightsBytes: Uint8Array;
  modelVersion: string;
  seatsToAnalyze?: number[];
  onProgress?: (p: ReviewProgress) => void;
}

export async function runPrismReview(opts: RunPrismReviewOptions): Promise<ReviewResultV1> {
  const { paipu, modelJson, weightsBytes, modelVersion, onProgress } = opts;
  const players: 3 | 4 = paipu.mode === '3p' ? 3 : 4;
  const targetSeats =
    opts.seatsToAnalyze && opts.seatsToAnalyze.length > 0
      ? opts.seatsToAnalyze
      : Array.from({ length: players }, (_, i) => i);

  const adaptedResults = paipu.rounds.map((rnd) => adaptRoundEventsForEngine(rnd.events, players));
  const roundFlags = adaptedResults.map((a) => a.flags);
  const ruleNotes = buildRuleNotesFromAdaptation({
    engine: 'prism',
    akaFlag: paipu.aka_flag,
    roundFlags,
  });

  const remapDecisionIndices = (decisions: ReviewDecision[], idxMap: number[]) => {
    for (const dec of decisions) {
      if (typeof dec.step_idx === 'number' && idxMap[dec.step_idx] !== undefined) {
        dec.step_idx = idxMap[dec.step_idx];
      }
      if (
        typeof dec.trigger_event_idx === 'number' &&
        idxMap[dec.trigger_event_idx] !== undefined
      ) {
        dec.trigger_event_idx = idxMap[dec.trigger_event_idx];
      }
    }
  };

  onProgress?.({
    stage: 'loading_model',
    completed: 0,
    total: paipu.rounds.length,
    detail: `${modelVersion} 로드 중…`,
  });

  const useNativeJni = Boolean(opts.modelId) && isNativeEngineAvailable();

  if (useNativeJni && opts.modelId) {
    const roundsReq = paipu.rounds.map((rnd, i) => ({
      events: adaptedResults[i].events,
      seats: targetSeats,
      east_only: paipu.round_type === 2 || paipu.round_type === 1,
      round_no: rnd.round_no,
    }));
    const allDecs = await runNativeAndroidReview({
      engine: 'prism',
      modelId: opts.modelId,
      modelJson,
      weightsBytes,
      roundsReq,
      onProgress: (p) =>
        onProgress?.({
          stage: 'analyzing',
          completed: p.completed,
          total: p.total,
          detail: p.detail,
        }),
    });
    const roundsOut: ReviewRound[] = paipu.rounds.map((rnd, i) => {
      const rawDecisions = allDecs[i] ?? [];
      remapDecisionIndices(rawDecisions, adaptedResults[i].adaptedToRawIdx);
      const decisions = rnd.review_start_step
        ? rawDecisions.filter((d) => isDecisionAtOrAfterReviewStart(d, rnd.review_start_step))
        : rawDecisions;
      for (const dec of decisions) {
        dec.severity = classifySeverity(dec.ev_loss, paipu.mode, {
          actualRank: dec.actual_rank,
          prob: dec.prob,
          ledToDealIn: dec.led_to_deal_in,
          metricType: 'ev',
        });
      }
      return { ...rnd, decisions };
    });
    const result: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'ev',
      paipu_id: paipu.paipu_id,
      source_name: paipu.source_name,
      paipu_url: paipu.paipu_url,
      rule_disp: paipu.rule_disp,
      title_disp: paipu.title_disp,
      mode: paipu.mode,
      room_code: 0,
      round_type: paipu.round_type,
      start_at: Math.floor(Date.now() / 1000),
      game_time_ms: paipu.game_time_ms,
      model_version: modelVersion,
      engine: 'prism',
      backend_used: isDesktopNativeApp()
        ? `${getDesktopPlatform()}-native-rust`
        : 'android-native-jni',
      seats: paipu.seats,
      rounds: roundsOut,
    };
    if (ruleNotes.length) result.rule_notes = ruleNotes;
    result.seat_summaries = summarizeReviewSeats(result);
    return result;
  }

  const client = new PrismWorkerClient();
  try {
    await client.init(JSON.stringify(modelJson), weightsBytes);

    const roundsOut: ReviewRound[] = [];
    for (let i = 0; i < paipu.rounds.length; i++) {
      const rnd = paipu.rounds[i];
      onProgress?.({
        stage: 'analyzing',
        completed: i,
        total: paipu.rounds.length,
        detail: `Epsilon-Prism · ${i + 1}/${paipu.rounds.length}국 분석 중…`,
      });

      const rawDecisions = await client.evalRound({
        events: adaptedResults[i].events,
        seats: targetSeats,
        east_only: paipu.round_type === 2 || paipu.round_type === 1,
        round_no: rnd.round_no,
      });
      remapDecisionIndices(rawDecisions, adaptedResults[i].adaptedToRawIdx);
      const decisions = rnd.review_start_step
        ? rawDecisions.filter((d) => isDecisionAtOrAfterReviewStart(d, rnd.review_start_step))
        : rawDecisions;

      for (const dec of decisions) {
        dec.severity = classifySeverity(dec.ev_loss, paipu.mode, {
          actualRank: dec.actual_rank,
          prob: dec.prob,
          ledToDealIn: dec.led_to_deal_in,
          metricType: 'ev',
        });
      }

      roundsOut.push({
        ...rnd,
        decisions,
      });
    }

    onProgress?.({
      stage: 'finalizing',
      completed: paipu.rounds.length,
      total: paipu.rounds.length,
      detail: '복기 통계 집계 중…',
    });

    const result: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'ev',
      paipu_id: paipu.paipu_id,
      source_name: paipu.source_name,
      paipu_url: paipu.paipu_url,
      rule_disp: paipu.rule_disp,
      title_disp: paipu.title_disp,
      mode: paipu.mode,
      room_code: 0,
      round_type: paipu.round_type,
      start_at: Math.floor(Date.now() / 1000),
      game_time_ms: paipu.game_time_ms,
      model_version: modelVersion,
      engine: 'prism',
      backend_used: 'wasm-simd',
      seats: paipu.seats,
      rounds: roundsOut,
    };
    if (ruleNotes.length) result.rule_notes = ruleNotes;
    result.seat_summaries = summarizeReviewSeats(result);
    return result;
  } finally {
    await client.close();
  }
}

export async function runPrismWhatIf(
  req: WhatIfRequest,
  modelJson: Record<string, unknown>,
  weightsBytes: Uint8Array,
): Promise<WhatIfResponse> {
  const t0 = performance.now();
  const players: 3 | 4 = req.mode === '3p' ? 3 : 4;
  const effEdits: Record<string, unknown> = req.edits ? { ...req.edits } : {};
  if (!Object.keys(effEdits).length && req.old_tile && req.new_tile) {
    effEdits.hand = [{ old_tile: req.old_tile, new_tile: req.new_tile }];
  }

  const adapted = adaptWhatIfPrefix(req.events, players, req.step_idx);
  const { prefix, before, after } = mutateEventsForBoardEdit(adapted.events, {
    seat: req.seat,
    stepIdx: adapted.stepIdx,
    edits: effEdits,
    roundType: req.round_type,
    pnum: players,
  });

  const client = new PrismWorkerClient();
  try {
    await client.init(JSON.stringify(modelJson), weightsBytes);
    const evaluated = await client.evalWhatIf({
      prefix,
      seat: req.seat,
      east_only: req.round_type === 2 || req.round_type === 1,
    });
    return {
      ok: true,
      model_version: req.model_version,
      metric_type: 'ev',
      elapsed_ms: Math.round(performance.now() - t0),
      best: evaluated.candidates[0]?.action ?? '',
      swapped_hand: after.hands[req.seat] ?? [],
      drawn: after.drawn[req.seat] ?? null,
      dora: after.dora,
      scores: after.scores,
      honba: after.honba,
      kyotaku: after.kyotaku,
      rivers: after.rivers,
      melds: after.melds,
      before: before as unknown as Record<string, unknown>,
      after: after as unknown as Record<string, unknown>,
      candidates: evaluated.candidates,
      tenpai: evaluated.tenpai,
      hand_deal_in: evaluated.hand_deal_in,
      hand_danger_points: evaluated.hand_danger_points,
    };
  } finally {
    await client.close();
  }
}
