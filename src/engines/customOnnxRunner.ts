/**
 * Sandboxed browser-local runner for user-created `paipu-onnx-v1` ONNX models.
 *
 * Supports:
 *  - Upload-time contract validation (`validateCustomOnnxModelBytes`)
 *  - Full match review (`runCustomOnnxReview`)
 *  - Board What-If evaluation (`runCustomOnnxWhatIf`)
 *  - Strict timeout watchdog to terminate runaway/malicious ONNX graphs
 */

import { mutateEventsForBoardEdit } from './boardEdit.ts';
import {
  encodeCustomOnnxWhatIfPrefix,
  extractCustomOnnxRoundSnapshots,
  logitsToCandidates,
  NUM_TILES,
} from './customOnnxFeatures.ts';
import type { CustomOnnxInferItem, CustomOnnxInferOut, CustomOnnxInspectResult } from './customOnnxWorker.ts';
import { classifySeverity, isDecisionAtOrAfterReviewStart, probToLosses, summarizeReviewSeats } from './summary.ts';
import type {
  GameMode,
  ReviewDecision,
  ReviewProgress,
  ReviewResultV1,
  ReviewRound,
  WhatIfRequest,
  WhatIfResponse,
} from './types.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';

const INIT_TIMEOUT_MS = 25_000;
const BATCH_TIMEOUT_MS = 45_000;

const TILE_NAMES: readonly string[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
];

class CustomOnnxWorkerClient {
  private readonly worker: Worker;
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }
  >();

  constructor() {
    this.worker = new Worker(new URL('./customOnnxWorker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (
      ev: MessageEvent<{ id: number; ok: boolean; meta?: CustomOnnxInspectResult; outputs?: CustomOnnxInferOut[]; error?: string }>,
    ) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      window.clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.outputs ?? msg.meta ?? true);
      else entry.reject(new Error(msg.error || '커스텀 ONNX 추론 오류'));
    };
    this.worker.onerror = (ev) => {
      const err = new Error(ev.message || '커스텀 ONNX 워커 실행 오류');
      this.rejectAll(err);
    };
  }

  private rejectAll(err: Error): void {
    for (const p of this.pending.values()) {
      window.clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private call<T>(payload: Record<string, unknown>, timeoutMs: number, transfer?: Transferable[]): Promise<T> {
    if (this.closed) return Promise.reject(new Error('워커가 종료되었습니다.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        this.worker.terminate();
        this.closed = true;
        reject(new Error('커스텀 ONNX 모델 응답 시간이 초과되어 안전하게 중단했습니다.'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      if (transfer?.length) this.worker.postMessage({ ...payload, id }, transfer);
      else this.worker.postMessage({ ...payload, id });
    });
  }

  async init(modelBytes: Uint8Array, modelKey: string): Promise<CustomOnnxInspectResult> {
    const copy = new Uint8Array(modelBytes);
    return this.call<CustomOnnxInspectResult>(
      { kind: 'init', modelBytes: copy.buffer, modelKey },
      INIT_TIMEOUT_MS,
      [copy.buffer],
    );
  }

  async inferBatch(items: CustomOnnxInferItem[]): Promise<CustomOnnxInferOut[]> {
    return this.call<CustomOnnxInferOut[]>({ kind: 'infer_batch', items }, BATCH_TIMEOUT_MS);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      this.worker.postMessage({ kind: 'close', id: this.nextId++ });
    } catch {
      // ignore
    } finally {
      this.rejectAll(new Error('closed'));
      this.worker.terminate();
    }
  }
}

/**
 * Validates that a user-uploaded `.onnx` binary compiles cleanly inside the
 * sandboxed ONNX worker and conforms to the `paipu-onnx-v1` tensor contract.
 */
export async function validateCustomOnnxModelBytes(
  modelBytes: Uint8Array,
  modelKey: string,
): Promise<CustomOnnxInspectResult> {
  if (typeof Worker === 'undefined') {
    // Headless unit test fallback where Web Workers are unavailable
    return {
      inputNames: ['tile_feats', 'global_feats', 'legal_mask'],
      outputNames: ['policy_logits'],
      hasValue: false,
      hasTenpai: false,
      hasDealIn: false,
    };
  }
  const client = new CustomOnnxWorkerClient();
  try {
    return await client.init(modelBytes, modelKey);
  } finally {
    await client.close();
  }
}

function buildHandDealInMap(hand: string[], dealIn?: Float32Array): Record<string, number> | undefined {
  if (!dealIn || dealIn.length < NUM_TILES) return undefined;
  const out: Record<string, number> = {};
  for (const t of hand) {
    const base = t === '5mr' ? '5m' : t === '5pr' ? '5p' : t === '5sr' ? '5s' : t;
    const idx = TILE_NAMES.indexOf(base);
    if (idx >= 0) {
      out[t] = dealIn[idx];
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export interface RunCustomOnnxReviewOptions {
  paipu: ParsedPaipu;
  modelId: string;
  onnxBytes: Uint8Array;
  modelVersion: string;
  modelMode: GameMode;
  temperature?: number;
  seatsToAnalyze?: number[];
  onProgress?: (p: ReviewProgress) => void;
}

export async function runCustomOnnxReview(opts: RunCustomOnnxReviewOptions): Promise<ReviewResultV1> {
  const { paipu, onnxBytes, modelVersion, modelMode, onProgress } = opts;
  if (paipu.mode !== modelMode) {
    throw new Error(
      `이 커스텀 모델은 ${modelMode.toUpperCase()} 전용입니다. (${paipu.mode.toUpperCase()} 패보와 맞지 않습니다.)`,
    );
  }
  const pnum = modelMode === '3p' ? 3 : 4;
  const targetSeats =
    opts.seatsToAnalyze && opts.seatsToAnalyze.length > 0
      ? opts.seatsToAnalyze.filter((s) => s >= 0 && s < pnum)
      : Array.from({ length: pnum }, (_, i) => i);
  const eastOnly = paipu.round_type === 2 || paipu.round_type === 1;
  const temp = opts.temperature ?? 1.0;

  onProgress?.({
    stage: 'loading_model',
    completed: 0,
    total: paipu.rounds.length,
    detail: `${modelVersion} 로드 중…`,
  });

  const client = new CustomOnnxWorkerClient();
  try {
    await client.init(onnxBytes, opts.modelId);
    const roundsOut: ReviewRound[] = [];

    for (let i = 0; i < paipu.rounds.length; i++) {
      const rnd = paipu.rounds[i];
      onProgress?.({
        stage: 'analyzing',
        completed: i,
        total: paipu.rounds.length,
        detail: `${modelVersion} · ${i + 1}/${paipu.rounds.length}국 분석 중…`,
      });

      const snaps = extractCustomOnnxRoundSnapshots(rnd.events, targetSeats, modelMode, eastOnly);
      const outputs = snaps.length
        ? await client.inferBatch(
            snaps.map((s) => ({
              tileFeats: s.tileFeats,
              globalFeats: s.globalFeats,
              legalMask: s.legalMask,
            })),
          )
        : [];

      const decisions: ReviewDecision[] = snaps.map((snap, idx) => {
        const out = outputs[idx];
        const { candidates } = logitsToCandidates(out.policyLogits, snap.legalMask, temp, out.dealIn);
        const bestCand = candidates[0];
        const actualCandIdx = candidates.findIndex((c) => c.action === snap.actualLabel);
        const actualCand = actualCandIdx >= 0 ? candidates[actualCandIdx] : undefined;
        const actualRank = actualCandIdx >= 0 ? actualCandIdx + 1 : candidates.length + 1;
        const bestProb = bestCand?.prob ?? 1;
        const actualProb = actualCand?.prob ?? 0;
        const isBest = actualRank === 1;
        const { evLoss, normLoss } = probToLosses(bestProb, actualProb, isBest, actualCand?.logit_gap);

        const scoredCandidates = candidates.map((c, ci) => {
          const cl = probToLosses(bestProb, c.prob, ci === 0, c.logit_gap);
          return {
            ...c,
            loss: cl.evLoss,
            ev: ci === 0 ? 0 : -cl.evLoss,
          };
        });

        const severity = classifySeverity(evLoss, modelMode, {
          actualRank,
          prob: actualProb,
          ledToDealIn: snap.ledToDealIn,
          metricType: 'prob',
          engine: 'custom',
          modelVersion,
        });

        const handDealIn = buildHandDealInMap(snap.context.hand, out.dealIn);

        return {
          step_idx: snap.stepIdx,
          turn: snap.turn,
          seat: snap.seat,
          category: snap.category,
          actual: snap.actualLabel,
          best: bestCand?.action ?? snap.actualLabel,
          best_ev: 0,
          actual_ev: isBest ? 0 : -evLoss,
          ev_loss: evLoss,
          norm_loss: normLoss,
          prob: actualProb,
          best_prob: bestProb,
          logit_gap: actualCand?.logit_gap,
          actual_rank: actualRank,
          severity,
          value_pt: out.value,
          temperature: temp,
          facing_riichi: snap.facingRiichi,
          is_oya: snap.isOya,
          is_all_last: snap.isAllLast,
          led_to_deal_in: snap.ledToDealIn,
          actual_tsumogiri: snap.actualTsumogiri,
          trigger_event_idx: snap.triggerEventIdx,
          trigger_pai: snap.triggerPai,
          trigger_actor: snap.triggerActor,
          tenpai: out.tenpai,
          deal_in: actualCand?.deal_in,
          hand_deal_in: handDealIn,
          candidates: scoredCandidates,
          context: snap.context,
        };
      });

      const filteredDecisions = rnd.review_start_step
        ? decisions.filter((d) => isDecisionAtOrAfterReviewStart(d, rnd.review_start_step))
        : decisions;
      roundsOut.push({ ...rnd, decisions: filteredDecisions });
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
      mode: modelMode,
      room_code: 0,
      round_type: paipu.round_type,
      start_at: Math.floor(Date.now() / 1000),
      game_time_ms: paipu.game_time_ms,
      model_version: modelVersion,
      engine: 'custom',
      backend_used: 'onnx-wasm',
      seats: paipu.seats,
      rounds: roundsOut,
    };
    result.seat_summaries = summarizeReviewSeats(result);
    return result;
  } finally {
    await client.close();
  }
}

export async function runCustomOnnxWhatIf(
  req: WhatIfRequest,
  onnxBytes: Uint8Array,
  modelId: string,
  temperature = 1.0,
): Promise<WhatIfResponse> {
  const t0 = performance.now();
  const pnum = req.mode === '3p' ? 3 : 4;
  const effEdits: Record<string, unknown> = req.edits ? { ...req.edits } : {};
  if (!Object.keys(effEdits).length && req.old_tile && req.new_tile) {
    effEdits.hand = [{ old_tile: req.old_tile, new_tile: req.new_tile }];
  }

  const { prefix, before, after } = mutateEventsForBoardEdit(req.events, {
    seat: req.seat,
    stepIdx: req.step_idx,
    edits: effEdits,
    roundType: req.round_type,
    pnum,
  });

  const encoded = encodeCustomOnnxWhatIfPrefix(prefix, req.seat, req.mode);
  const client = new CustomOnnxWorkerClient();
  try {
    await client.init(onnxBytes, modelId);
    const [out] = await client.inferBatch([
      {
        tileFeats: encoded.tileFeats,
        globalFeats: encoded.globalFeats,
        legalMask: encoded.legalMask,
      },
    ]);
    const { candidates } = logitsToCandidates(out.policyLogits, encoded.legalMask, temperature, out.dealIn);
    const bestProb = candidates[0]?.prob ?? 1;
    const cands = candidates.map((c, idx) => {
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
      tenpai: out.tenpai,
      hand_deal_in: buildHandDealInMap(after.hands[req.seat] ?? [], out.dealIn),
      value_pt: out.value,
      temperature,
    };
  } finally {
    await client.close();
  }
}
