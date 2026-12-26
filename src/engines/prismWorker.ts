/**
 * Dedicated Web Worker hosting Epsilon-Prism WASM SIMD128 (`prism_wasm.wasm`).
 * Keeps model weights and neural network inference completely off the main thread.
 */

interface PrismWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  prism_alloc(len: number): number;
  prism_dealloc(ptr: number, len: number): void;
  prism_last_error(): number;
  prism_load_model(jsonPtr: number, jsonLen: number, wPtr: number, wLen: number): number;
  prism_free_model(modelPtr: number): void;
  prism_eval_round(modelPtr: number, reqPtr: number): number;
  prism_eval_whatif(modelPtr: number, reqPtr: number): number;
}

type WorkerReq =
  | { id: number; kind: 'init'; wasmUrl: string; modelJson: string; weightsBytes: Uint8Array }
  | { id: number; kind: 'eval_round'; reqJson: string }
  | { id: number; kind: 'eval_whatif'; reqJson: string }
  | { id: number; kind: 'close' };

let wasm: PrismWasmExports | null = null;
let modelPtr = 0;

const decoder = new TextDecoder('utf-8');
const encoder = new TextEncoder();

function readCString(ptr: number): string {
  if (!wasm || !ptr) return '';
  const mem = new Uint8Array(wasm.memory.buffer);
  let end = ptr;
  while (end < mem.length && mem[end] !== 0) end++;
  return decoder.decode(mem.subarray(ptr, end));
}

function writeCString(str: string): { ptr: number; len: number } {
  const bytes = encoder.encode(str);
  if (bytes.length > 4 * 1024 * 1024 || str.includes('\0')) throw new Error('잘못된 추론 요청입니다.');
  const len = bytes.length + 1;
  const ptr = wasm!.prism_alloc(len);
  if (!ptr) throw new Error('WASM 메모리 할당 실패');
  const mem = new Uint8Array(wasm!.memory.buffer);
  mem.set(bytes, ptr);
  mem[ptr + bytes.length] = 0;
  return { ptr, len };
}

async function handleInit(wasmUrl: string, modelJson: string, weightsBytes: Uint8Array) {
  if (wasm && modelPtr) {
    wasm.prism_free_model(modelPtr);
    modelPtr = 0;
  }
  if (!wasm) {
    const resp = await fetch(wasmUrl);
    if (!resp.ok) throw new Error(`prism_wasm.wasm 로드 실패 (HTTP ${resp.status})`);
    const bytes = await resp.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    wasm = instance.exports as PrismWasmExports;
  }

  const jsonBytes = encoder.encode(modelJson);
  if (jsonBytes.length > 4 * 1024 * 1024) throw new Error('model.json 크기 초과');
  const jPtr = wasm.prism_alloc(jsonBytes.length);
  if (!jPtr) throw new Error('WASM 메모리 할당 실패');
  let wPtr = 0;
  try {
    wPtr = wasm.prism_alloc(weightsBytes.byteLength);
    if (!wPtr) throw new Error('WASM 메모리 할당 실패');
    const mem = new Uint8Array(wasm.memory.buffer);
    mem.set(jsonBytes, jPtr);
    mem.set(weightsBytes, wPtr);
    modelPtr = wasm.prism_load_model(jPtr, jsonBytes.length, wPtr, weightsBytes.byteLength);
    if (!modelPtr) {
      const err = readCString(wasm.prism_last_error()) || 'Epsilon-Prism 모델 로드 실패';
      throw new Error(err);
    }
  } finally {
    wasm.prism_dealloc(jPtr, jsonBytes.length);
    if (wPtr) wasm.prism_dealloc(wPtr, weightsBytes.byteLength);
  }
}

self.onmessage = async (ev: MessageEvent<WorkerReq>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      await handleInit(msg.wasmUrl, msg.modelJson, msg.weightsBytes);
      self.postMessage({ id: msg.id, ok: true });
      return;
    }
    if (msg.kind === 'eval_round') {
      if (!wasm || !modelPtr) throw new Error('Prism 모델이 초기화되지 않았습니다.');
      const { ptr, len } = writeCString(msg.reqJson);
      try {
        const outPtr = wasm.prism_eval_round(modelPtr, ptr);
        if (!outPtr) {
          throw new Error(readCString(wasm.prism_last_error()) || '국 분석 실패');
        }
        const outStr = readCString(outPtr);
        self.postMessage({ id: msg.id, ok: true, json: outStr });
      } finally {
        wasm.prism_dealloc(ptr, len);
      }
      return;
    }
    if (msg.kind === 'eval_whatif') {
      if (!wasm || !modelPtr) throw new Error('Prism 모델이 초기화되지 않았습니다.');
      const { ptr, len } = writeCString(msg.reqJson);
      try {
        const outPtr = wasm.prism_eval_whatif(modelPtr, ptr);
        if (!outPtr) {
          throw new Error(readCString(wasm.prism_last_error()) || 'What-If 분석 실패');
        }
        const outStr = readCString(outPtr);
        self.postMessage({ id: msg.id, ok: true, json: outStr });
      } finally {
        wasm.prism_dealloc(ptr, len);
      }
      return;
    }
    if (msg.kind === 'close') {
      if (wasm && modelPtr) {
        wasm.prism_free_model(modelPtr);
        modelPtr = 0;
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
