/**
 * Browser-local PxR (`ShintaroMinami/pxr-mahjong`) Review & What-If runner.
 * Orchestrates `pxrWorker.ts` (`pxr_wasm.wasm`) using official `.pt` weights
 * stored in the local OPFS Model Vault.
 */

import { mutateEventsForBoardEdit } from './boardEdit.ts';
import { adaptRoundEventsForEngine, adaptWhatIfPrefix, buildRuleNotesFromAdaptation } from './holoRules.ts';
import { classifySeverity, isDecisionAtOrAfterReviewStart, probToLosses, summarizeReviewSeats } from './summary.ts';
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

class PxrWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (v: { json?: string }) => void; reject: (e: Error) => void }
  >();

  constructor() {
    this.worker = new Worker(new URL('./pxrWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (
      ev: MessageEvent<{ id: number; ok: boolean; json?: string; error?: string }>,
    ) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve({ json: msg.json });
      else entry.reject(new Error(msg.error || 'PxR worker error'));
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || 'PxR worker crashed');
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

  async init(ptBytes: Uint8Array): Promise<void> {
    const wasmUrl = new URL(`/pxr/pxr_wasm.wasm?v=${import.meta.env.PAIPU_BUILD_ID}`, window.location.origin).href;
    const copy = new Uint8Array(ptBytes);
    await this.call({ kind: 'init', wasmUrl, ptBytes: copy }, [copy.buffer]);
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

export interface RunPxrReviewOptions {
  paipu: ParsedPaipu;
  modelId?: string;
  ptBytes: Uint8Array;
  modelVersion: string;
  seatsToAnalyze?: number[];
  onProgress?: (p: ReviewProgress) => void;
}

export async function runPxrReview(opts: RunPxrReviewOptions): Promise<ReviewResultV1> {
  const { paipu, ptBytes, modelVersion, onProgress } = opts;
  if (paipu.mode !== '4p') {
    throw new Error('PxR 모델은 현재 4인 마작(4P) 패보만 지원합니다.');
  }
  const targetSeats =
    opts.seatsToAnalyze && opts.seatsToAnalyze.length > 0
      ? opts.seatsToAnalyze
      : [0, 1, 2, 3];

  const adaptedResults = paipu.rounds.map((rnd) => adaptRoundEventsForEngine(rnd.events, 4));
  const roundFlags = adaptedResults.map((a) => a.flags);
  const ruleNotes = buildRuleNotesFromAdaptation({
    engine: 'pxr',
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
      engine: 'pxr',
      modelId: opts.modelId,
      weightsBytes: ptBytes,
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
        const bestProb = dec.best_prob ?? dec.candidates[0]?.prob ?? 1;
        const isBest = dec.actual_rank === 1;
        const { evLoss, normLoss } = probToLosses(bestProb, dec.prob, isBest, dec.logit_gap);
        dec.ev_loss = evLoss;
        dec.norm_loss = normLoss;
        dec.actual_ev = isBest ? 0 : -evLoss;
        dec.best_ev = 0;
        for (const c of dec.candidates) {
          const cBest = c.action === dec.best;
          const cl = probToLosses(bestProb, c.prob, cBest, c.logit_gap);
          c.loss = cl.evLoss;
          c.ev = cBest ? 0 : -cl.evLoss;
        }
        dec.severity = classifySeverity(dec.ev_loss, '4p', {
          actualRank: dec.actual_rank,
          prob: dec.prob,
          ledToDealIn: dec.led_to_deal_in,
          metricType: 'prob',
          engine: 'pxr',
          modelVersion,
        });
      }
      return { ...rnd, decisions };
    });
    const result: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'prob',
      paipu_id: paipu.paipu_id,
      source_name: paipu.source_name,
      paipu_url: paipu.paipu_url,
      rule_disp: paipu.rule_disp,
      title_disp: paipu.title_disp,
      mode: '4p',
      room_code: 0,
      round_type: paipu.round_type,
      start_at: Math.floor(Date.now() / 1000),
      game_time_ms: paipu.game_time_ms,
      model_version: modelVersion,
      engine: 'pxr',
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

  const client = new PxrWorkerClient();
  try {
    await client.init(ptBytes);

    const roundsOut: ReviewRound[] = [];
    for (let i = 0; i < paipu.rounds.length; i++) {
      const rnd = paipu.rounds[i];
      onProgress?.({
        stage: 'analyzing',
        completed: i,
        total: paipu.rounds.length,
        detail: `PxR · ${i + 1}/${paipu.rounds.length}국 분석 중…`,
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
        const bestProb = dec.best_prob ?? dec.candidates[0]?.prob ?? 1;
        const isBest = dec.actual_rank === 1;
        const { evLoss, normLoss } = probToLosses(bestProb, dec.prob, isBest, dec.logit_gap);
        dec.ev_loss = evLoss;
        dec.norm_loss = normLoss;
        dec.actual_ev = isBest ? 0 : -evLoss;
        dec.best_ev = 0;
        for (const c of dec.candidates) {
          const cBest = c.action === dec.best;
          const cl = probToLosses(bestProb, c.prob, cBest, c.logit_gap);
          c.loss = cl.evLoss;
          c.ev = cBest ? 0 : -cl.evLoss;
        }
        dec.severity = classifySeverity(dec.ev_loss, '4p', {
          actualRank: dec.actual_rank,
          prob: dec.prob,
          ledToDealIn: dec.led_to_deal_in,
          metricType: 'prob',
          engine: 'pxr',
          modelVersion,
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
      metric_type: 'prob',
      paipu_id: paipu.paipu_id,
      source_name: paipu.source_name,
      paipu_url: paipu.paipu_url,
      rule_disp: paipu.rule_disp,
      title_disp: paipu.title_disp,
      mode: '4p',
      room_code: 0,
      round_type: paipu.round_type,
      start_at: Math.floor(Date.now() / 1000),
      game_time_ms: paipu.game_time_ms,
      model_version: modelVersion,
      engine: 'pxr',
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

export async function runPxrWhatIf(
  req: WhatIfRequest,
  ptBytes: Uint8Array,
): Promise<WhatIfResponse> {
  const t0 = performance.now();
  if (req.mode !== '4p') {
    throw new Error('PxR What-If는 4인 마작(4P)만 지원합니다.');
  }
  const effEdits: Record<string, unknown> = req.edits ? { ...req.edits } : {};
  if (!Object.keys(effEdits).length && req.old_tile && req.new_tile) {
    effEdits.hand = [{ old_tile: req.old_tile, new_tile: req.new_tile }];
  }

  const adapted = adaptWhatIfPrefix(req.events, 4, req.step_idx);
  const { prefix, before, after } = mutateEventsForBoardEdit(adapted.events, {
    seat: req.seat,
    stepIdx: adapted.stepIdx,
    edits: effEdits,
    roundType: req.round_type,
    pnum: 4,
  });

  const client = new PxrWorkerClient();
  try {
    await client.init(ptBytes);
    const evaluated = await client.evalWhatIf({
      prefix,
      seat: req.seat,
      east_only: req.round_type === 2 || req.round_type === 1,
    });
    const bestProb = evaluated.candidates[0]?.prob ?? 1;
    const cands = evaluated.candidates.map((c, idx) => {
      const cl = probToLosses(bestProb, c.prob, idx === 0, c.logit_gap);
      return { ...c, loss: cl.evLoss, ev: idx === 0 ? 0 : -cl.evLoss };
    });
    return {
      ok: true,
      model_version: req.model_version,
      metric_type: 'prob',
      elapsed_ms: Math.round(performance.now() - t0),
      best: cands[0]?.action ?? '',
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
      candidates: cands,
      tenpai: evaluated.tenpai,
      hand_deal_in: evaluated.hand_deal_in,
    };
  } finally {
    await client.close();
  }
}
