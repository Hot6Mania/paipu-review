/**
 * Browser-local ONNX Vision Model Vault (Mahjong-YOLO26n) powered by OPFS
 * with automatic IndexedDB fallback — mirrors `modelVault.ts` without mixing
 * vision weights into mahjong AI review model lists.
 */

import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import { MAX_MODEL_UPLOAD_BYTES } from '../parsers/sanitize.ts';
import { sha256Hex } from './modelVault.ts';

export interface VisionModelCatalogEntry {
  id: string;
  name: string;
  version: string;
  fileName: string;
  sizeLabel: string;
  sizeBytes: number;
  sha256: string;
  description: string;
  repo: string;
  downloadUrl: string;
  releaseUrl: string;
}

export interface StoredVisionModelMeta {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: number;
  isOfficial: boolean;
}

export interface VisionDownloadProgress {
  loaded: number;
  total: number;
  phase: 'connecting' | 'downloading' | 'saving';
}

export const VISION_YOLO_MODEL: VisionModelCatalogEntry = {
  id: 'vision-yolo26n',
  name: 'Mahjong-YOLO26n',
  version: 'yolo26n-2026',
  fileName: 'mahjong-yolo26n.onnx',
  sizeLabel: '9.4 MB',
  sizeBytes: 9_888_272,
  sha256: 'e810bd3017181b5ed60696bbe23148a8750b1654a25567818fbf0a336c6cffe0',
  description: '오프라인 실물 마작 사진에서 손패·도라·버림패를 기기 내 ONNX로 자동 인식 (mAP50 91%)',
  repo: 'nikmomo/Mahjong-YOLO',
  downloadUrl:
    'https://raw.githubusercontent.com/nikmomo/Mahjong-YOLO/main/models/nano/mahjong-yolo26n.onnx',
  releaseUrl: 'https://github.com/nikmomo/Mahjong-YOLO',
};

const DB_NAME = 'paipu-review-vision-vault';
const DB_VERSION = 1;
const STORE_META = 'vision_meta';
const STORE_BLOBS = 'vision_blobs';
const OPFS_DIR = 'paipu-review-models';
const BLOB_KEY = 'vision-yolo26n.onnx';
const META_KEY = 'vision-yolo26n';
const MAX_VISION_BYTES = Math.min(MAX_MODEL_UPLOAD_BYTES, 128 * 1024 * 1024);

function openVisionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Vision IndexedDB open failed'));
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openVisionDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName: string, value: unknown, key?: string): Promise<void> {
  const db = await openVisionDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = key !== undefined ? store.put(value, key) : store.put(value);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('비전 모델 저장이 취소되었습니다.'));
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openVisionDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('비전 모델 삭제가 취소되었습니다.'));
    req.onerror = () => reject(req.error);
  });
}

async function getOpfsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const storage = navigator.storage;
    if (!storage || typeof storage.getDirectory !== 'function') return null;
    const root = await storage.getDirectory();
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

async function writeVisionBlob(bytes: Uint8Array): Promise<void> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(BLOB_KEY, { create: true });
      const writable = await fh.createWritable();
      await writable.write(bytes as BufferSource);
      await writable.close();
      return;
    } catch {
      // Fall back to IndexedDB
    }
  }
  await idbPut(
    STORE_BLOBS,
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    BLOB_KEY,
  );
}

async function readVisionBlob(expectedSize: number): Promise<Uint8Array | null> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(BLOB_KEY);
      const file = await fh.getFile();
      if (file.size === expectedSize) {
        return new Uint8Array(await file.arrayBuffer());
      }
    } catch {
      // Fall back to IndexedDB
    }
  }
  const buf = await idbGet<ArrayBuffer | Uint8Array>(STORE_BLOBS, BLOB_KEY);
  if (!buf || buf.byteLength !== expectedSize) return null;
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

async function deleteVisionBlob(): Promise<void> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      await dir.removeEntry(BLOB_KEY);
    } catch {
      // ignore
    }
  }
  await idbDelete(STORE_BLOBS, BLOB_KEY).catch(() => {});
}

export async function getVisionModelMeta(): Promise<StoredVisionModelMeta | null> {
  try {
    const meta = await idbGet<StoredVisionModelMeta>(STORE_META, META_KEY);
    return meta ?? null;
  } catch {
    return null;
  }
}

export async function isVisionModelInstalled(): Promise<boolean> {
  const meta = await getVisionModelMeta();
  return Boolean(meta && meta.sizeBytes > 0 && /^[a-f0-9]{64}$/.test(meta.sha256));
}

export async function loadVisionModelBytes(): Promise<Uint8Array> {
  const meta = await getVisionModelMeta();
  if (!meta || !Number.isSafeInteger(meta.sizeBytes) || meta.sizeBytes < 1024) {
    throw new Error('사진 인식 모델(Mahjong-YOLO26n)이 설치되어 있지 않습니다.');
  }
  const bytes = await readVisionBlob(meta.sizeBytes);
  if (!bytes || (await sha256Hex(bytes)) !== meta.sha256) {
    throw new Error('저장된 사진 인식 모델 파일이 손상되었습니다. 다시 내려받아 주세요.');
  }
  return bytes;
}

export async function deleteVisionModel(): Promise<void> {
  await deleteVisionBlob();
  await idbDelete(STORE_META, META_KEY).catch(() => {});
}

export async function importVisionModelFile(file: File): Promise<StoredVisionModelMeta> {
  if (!/\.onnx$/i.test(file.name)) {
    throw new Error('ONNX (.onnx) 형식의 마작패 인식 모델 파일만 등록할 수 있습니다.');
  }
  if (file.size < 1024 || file.size > MAX_VISION_BYTES) {
    throw new Error('비전 모델 파일 크기가 허용 범위(1KB ~ 128MB)를 벗어났습니다.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const hash = await sha256Hex(bytes);
  const isOfficial = hash === VISION_YOLO_MODEL.sha256;
  const meta: StoredVisionModelMeta = {
    id: META_KEY,
    name: isOfficial ? VISION_YOLO_MODEL.name : file.name.replace(/\.onnx$/i, ''),
    fileName: file.name,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
    isOfficial,
  };
  await writeVisionBlob(bytes);
  await idbPut(STORE_META, meta);
  return meta;
}

export async function downloadVisionModel(
  onProgress?: (p: VisionDownloadProgress) => void,
): Promise<StoredVisionModelMeta> {
  const entry = VISION_YOLO_MODEL;
  onProgress?.({ loaded: 0, total: entry.sizeBytes, phase: 'connecting' });
  const qs = `id=${encodeURIComponent(entry.id)}`;
  const candidates = [`/api/model-proxy?${qs}`];
  const apiBase = getSavedConvertApiUrl();
  if (apiBase) {
    candidates.push(`${apiBase}/api/model-proxy?${qs}`);
  }

  let resp: Response | null = null;
  for (const url of candidates) {
    try {
      const r = await fetch(url, { redirect: 'error' });
      const ctype = r.headers.get('content-type') || '';
      if (r.status === 200 && r.body && !ctype.toLowerCase().includes('text/html')) {
        resp = r;
        break;
      }
      await r.body?.cancel();
    } catch {
      // try next candidate
    }
  }

  if (!resp || !resp.body) {
    throw new Error(
      `사진 인식 모델 자동 다운로드에 실패했습니다. ${entry.fileName} 파일을 직접 받아 올려주세요.`,
    );
  }

  const total = entry.sizeBytes;
  onProgress?.({ loaded: 0, total, phase: 'downloading' });
  const bytes = new Uint8Array(total);
  const reader = resp.body.getReader();
  let loaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > total - loaded) {
        throw new Error('모델 파일 크기가 예상 크기를 초과했습니다.');
      }
      bytes.set(value, loaded);
      loaded += value.byteLength;
      onProgress?.({ loaded, total, phase: 'downloading' });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  if (loaded !== total || (await sha256Hex(bytes)) !== entry.sha256) {
    throw new Error('사진 인식 모델의 크기 또는 SHA-256이 일치하지 않습니다.');
  }

  onProgress?.({ loaded: total, total, phase: 'saving' });
  const meta: StoredVisionModelMeta = {
    id: META_KEY,
    name: entry.name,
    fileName: entry.fileName,
    sizeBytes: total,
    sha256: entry.sha256,
    uploadedAt: Date.now(),
    isOfficial: true,
  };
  await writeVisionBlob(bytes);
  await idbPut(STORE_META, meta);
  return meta;
}
