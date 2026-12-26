/**
 * Dedicated Web Worker hosting PxR WASM SIMD128 (`pxr_wasm.wasm`).
 * Loads official PyTorch `.pt` checkpoints (`pxr_7M_v1.2.pt`) directly in-browser
 * and runs 4P review & What-If inference off the main thread.
 */

export {};

interface PxrWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  pxr_alloc(len: number): number;
  pxr_free(ptr: number, len: number): void;
  pxr_last_error(): number;
  pxr_init_pt(ptPtr: number, ptLen: number): number;
  pxr_eval_round(reqPtr: number): number;
  pxr_eval_whatif(reqPtr: number): number;
}

type WorkerReq =
  | { id: number; kind: 'init'; wasmUrl: string; ptBytes: Uint8Array }
  | { id: number; kind: 'eval_round'; reqJson: string }
  | { id: number; kind: 'eval_whatif'; reqJson: string }
  | { id: number; kind: 'close' };

let wasm: PxrWasmExports | null = null;
let initialized = false;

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
  const ptr = wasm!.pxr_alloc(len);
  if (!ptr) throw new Error('WASM 메모리 할당 실패');
  const mem = new Uint8Array(wasm!.memory.buffer);
  mem.set(bytes, ptr);
  mem[ptr + bytes.length] = 0;
  return { ptr, len };
}

async function handleInit(wasmUrl: string, ptBytes: Uint8Array) {
  if (!wasm) {
    const resp = await fetch(wasmUrl);
    if (!resp.ok) throw new Error(`pxr_wasm.wasm 로드 실패 (HTTP ${resp.status})`);
    const bytes = await resp.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    wasm = instance.exports as PxrWasmExports;
  }

  initialized = false;
  const ptPtr = wasm.pxr_alloc(ptBytes.byteLength);
  if (!ptPtr) throw new Error('WASM 메모리 할당 실패');
  try {
    new Uint8Array(wasm.memory.buffer).set(ptBytes, ptPtr);
    const rc = wasm.pxr_init_pt(ptPtr, ptBytes.byteLength);
    if (rc !== 0) {
      const err = readCString(wasm.pxr_last_error()) || 'PxR 모델 로드 실패';
      throw new Error(err);
    }
    initialized = true;
  } finally {
    wasm.pxr_free(ptPtr, ptBytes.byteLength);
  }
}

self.onmessage = async (ev: MessageEvent<WorkerReq>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      await handleInit(msg.wasmUrl, msg.ptBytes);
      self.postMessage({ id: msg.id, ok: true });
      return;
    }
    if (msg.kind === 'eval_round') {
      if (!wasm || !initialized) throw new Error('PxR 모델이 초기화되지 않았습니다.');
      const { ptr, len } = writeCString(msg.reqJson);
      try {
        const outPtr = wasm.pxr_eval_round(ptr);
        if (!outPtr) {
          throw new Error(readCString(wasm.pxr_last_error()) || 'PxR 국 분석 실패');
        }
        const outStr = readCString(outPtr);
        self.postMessage({ id: msg.id, ok: true, json: outStr });
      } finally {
        wasm.pxr_free(ptr, len);
      }
      return;
    }
    if (msg.kind === 'eval_whatif') {
      if (!wasm || !initialized) throw new Error('PxR 모델이 초기화되지 않았습니다.');
      const { ptr, len } = writeCString(msg.reqJson);
      try {
        const outPtr = wasm.pxr_eval_whatif(ptr);
        if (!outPtr) {
          throw new Error(readCString(wasm.pxr_last_error()) || 'PxR What-If 분석 실패');
        }
        const outStr = readCString(outPtr);
        self.postMessage({ id: msg.id, ok: true, json: outStr });
      } finally {
        wasm.pxr_free(ptr, len);
      }
      return;
    }
    if (msg.kind === 'close') {
      initialized = false;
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
