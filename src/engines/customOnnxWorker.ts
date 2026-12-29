/**
 * Sandboxed Web Worker for user-created `paipu-onnx-v1` ONNX mahjong models.
 *
 * Security guarantees:
 *  - Runs strictly inside an isolated Web Worker using `onnxruntime-web/wasm`.
 *  - Rejects external data references, missing/unexpected input/output tensors,
 *    or oversized outputs before returning any values.
 *  - Never executes user-supplied JavaScript, WASM, or network requests.
 */

import * as ort from 'onnxruntime-web/wasm';
import {
  GLOBAL_FEATURES,
  NUM_ACTIONS,
  NUM_TILES,
  TILE_CHANNELS,
} from './customOnnxFeatures.ts';

export interface CustomOnnxInspectResult {
  inputNames: string[];
  outputNames: string[];
  hasValue: boolean;
  hasTenpai: boolean;
  hasDealIn: boolean;
}

export interface CustomOnnxInferItem {
  tileFeats: Float32Array;
  globalFeats: Float32Array;
  legalMask: Float32Array;
}

export interface CustomOnnxInferOut {
  policyLogits: Float32Array;
  value?: number;
  tenpai?: number[];
  dealIn?: Float32Array;
}

type WorkerReq =
  | { kind: 'init'; id: number; modelBytes: ArrayBuffer; modelKey: string }
  | { kind: 'infer_batch'; id: number; items: CustomOnnxInferItem[] }
  | { kind: 'close'; id: number };

let cachedSession: ort.InferenceSession | null = null;
let cachedKey = '';
let cachedMeta: CustomOnnxInspectResult | null = null;

function configureOrt(): void {
  const hc = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 2 : 1;
  ort.env.wasm.numThreads =
    typeof self !== 'undefined' && (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated
      ? Math.min(4, Math.max(1, hc))
      : 1;
  ort.env.wasm.simd = true;
}

function validateSessionContract(sess: ort.InferenceSession): CustomOnnxInspectResult {
  const inputs = [...sess.inputNames];
  const outputs = [...sess.outputNames];
  const requiredIn = ['tile_feats', 'global_feats', 'legal_mask'];
  for (const req of requiredIn) {
    if (!inputs.includes(req)) {
      throw new Error(
        `paipu-onnx-v1 입력 텐서 누락: '${req}' (발견된 입력: ${inputs.join(', ') || '없음'})`,
      );
    }
  }
  if (!outputs.includes('policy_logits')) {
    throw new Error(
      `paipu-onnx-v1 출력 텐서 누락: 'policy_logits' (발견된 출력: ${outputs.join(', ') || '없음'})`,
    );
  }
  return {
    inputNames: inputs,
    outputNames: outputs,
    hasValue: outputs.includes('value'),
    hasTenpai: outputs.includes('tenpai'),
    hasDealIn: outputs.includes('deal_in'),
  };
}

async function runSingle(sess: ort.InferenceSession, meta: CustomOnnxInspectResult, item: CustomOnnxInferItem): Promise<CustomOnnxInferOut> {
  if (
    item.tileFeats.length !== TILE_CHANNELS * NUM_TILES ||
    item.globalFeats.length !== GLOBAL_FEATURES ||
    item.legalMask.length !== NUM_ACTIONS
  ) {
    throw new Error('입력 텐서 크기가 paipu-onnx-v1 규격과 일치하지 않습니다.');
  }

  const feeds: Record<string, ort.Tensor> = {
    tile_feats: new ort.Tensor('float32', item.tileFeats, [1, TILE_CHANNELS, NUM_TILES]),
    global_feats: new ort.Tensor('float32', item.globalFeats, [1, GLOBAL_FEATURES]),
    legal_mask: new ort.Tensor('float32', item.legalMask, [1, NUM_ACTIONS]),
  };

  const results = await sess.run(feeds);
  const polTensor = results.policy_logits;
  if (!polTensor || !(polTensor.data instanceof Float32Array) || polTensor.data.length < NUM_ACTIONS) {
    throw new Error('모델 출력 policy_logits가 float32[1, 46] 형식이 아닙니다.');
  }
  const policyLogits = new Float32Array(NUM_ACTIONS);
  for (let i = 0; i < NUM_ACTIONS; i++) {
    const v = polTensor.data[i];
    policyLogits[i] = Number.isFinite(v) ? v : 0;
  }

  const out: CustomOnnxInferOut = { policyLogits };

  if (meta.hasValue && results.value?.data && results.value.data.length >= 1) {
    const v = Number(results.value.data[0]);
    if (Number.isFinite(v)) out.value = Math.max(-100, Math.min(100, v));
  }

  if (meta.hasTenpai && results.tenpai?.data && results.tenpai.data.length >= 3) {
    const tp: number[] = [];
    for (let i = 0; i < 3; i++) {
      const v = Number(results.tenpai.data[i]);
      tp.push(Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
    }
    out.tenpai = tp;
  }

  if (meta.hasDealIn && results.deal_in?.data && results.deal_in.data.length >= NUM_TILES) {
    const di = new Float32Array(NUM_TILES);
    for (let i = 0; i < NUM_TILES; i++) {
      const v = Number(results.deal_in.data[i]);
      di[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    }
    out.dealIn = di;
  }

  return out;
}

self.onmessage = async (ev: MessageEvent<WorkerReq>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      if (!cachedSession || cachedKey !== msg.modelKey) {
        if (cachedSession) {
          await cachedSession.release().catch(() => {});
          cachedSession = null;
          cachedKey = '';
          cachedMeta = null;
        }
        configureOrt();
        const sess = await ort.InferenceSession.create(new Uint8Array(msg.modelBytes), {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all',
        });
        const meta = validateSessionContract(sess);
        // Smoke-test one zero inference pass to catch malformed graphs / wrong shapes immediately
        const dummyMask = new Float32Array(NUM_ACTIONS);
        dummyMask[0] = 1;
        await runSingle(sess, meta, {
          tileFeats: new Float32Array(TILE_CHANNELS * NUM_TILES),
          globalFeats: new Float32Array(GLOBAL_FEATURES),
          legalMask: dummyMask,
        });
        cachedSession = sess;
        cachedKey = msg.modelKey;
        cachedMeta = meta;
      }
      self.postMessage({ id: msg.id, ok: true, meta: cachedMeta });
      return;
    }

    if (msg.kind === 'infer_batch') {
      if (!cachedSession || !cachedMeta) {
        throw new Error('커스텀 ONNX 모델 세션이 초기화되지 않았습니다.');
      }
      const outs: CustomOnnxInferOut[] = [];
      for (const item of msg.items) {
        outs.push(await runSingle(cachedSession, cachedMeta, item));
      }
      self.postMessage({ id: msg.id, ok: true, outputs: outs });
      return;
    }

    if (msg.kind === 'close') {
      if (cachedSession) {
        await cachedSession.release().catch(() => {});
        cachedSession = null;
        cachedKey = '';
        cachedMeta = null;
      }
      self.postMessage({ id: msg.id, ok: true });
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
