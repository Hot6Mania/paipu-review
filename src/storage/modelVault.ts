/**
 * Browser-local Model Vault powered by Origin Private File System (OPFS)
 * with automatic IndexedDB fallback for browsers without writable OPFS.
 *
 * Stores:
 *  - Miai `.safetensors` model packages (`riichi-4p-2612`, `riichi-4p-H-2612`, `riichi-3p-2612`, ...)
 *  - Epsilon-Prism models (`policy.json` + `m0/model.json` + `m0/weights.bin`, from `.zip` or folder upload)
 */

import { unzipSync } from 'fflate';
import { parseMikiriPackage } from '../engines/mikiri/safetensors.ts';
import type { GameMode, StoredModelMeta } from '../engines/types.ts';
import { MAX_MODEL_UPLOAD_BYTES, safeJsonParse } from '../parsers/sanitize.ts';

const DB_NAME = 'paipu-review-model-vault';
const DB_VERSION = 1;
const STORE_META = 'model_meta';
const STORE_BLOBS = 'model_blobs';
const OPFS_DIR = 'paipu-review-models';

const PRISM_INPUT_SCHEMAS: Record<string, GameMode> = {
  eeeb4f583cd2b92a: '4p',
  f22b982987b2d084: '3p',
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function openVaultDb(): Promise<IDBDatabase> {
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
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName: string, value: unknown, key?: string): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = key !== undefined ? store.put(value, key) : store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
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

async function writeBlob(key: string, bytes: Uint8Array): Promise<'opfs' | 'idb'> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(key, { create: true });
      const writable = await fh.createWritable();
      await writable.write(bytes as BufferSource);
      await writable.close();
      return 'opfs';
    } catch {
      // Fall back to IndexedDB if OPFS writable fails (e.g. Safari private mode)
    }
  }
  await idbPut(STORE_BLOBS, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), key);
  return 'idb';
}

async function readBlob(key: string): Promise<Uint8Array | null> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(key);
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      // Check IndexedDB fallback
    }
  }
  const buf = await idbGet<ArrayBuffer | Uint8Array>(STORE_BLOBS, key);
  if (!buf) return null;
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

async function deleteBlob(key: string): Promise<void> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      await dir.removeEntry(key);
    } catch {
      // ignore
    }
  }
  await idbDelete(STORE_BLOBS, key).catch(() => {});
}

export async function getStorageBackendInfo(): Promise<{
  backend: 'OPFS' | 'IndexedDB';
  usageBytes: number;
  quotaBytes: number;
}> {
  const dir = await getOpfsDir();
  let usageBytes = 0;
  let quotaBytes = 0;
  try {
    const est = await navigator.storage?.estimate?.();
    usageBytes = est?.usage ?? 0;
    quotaBytes = est?.quota ?? 0;
  } catch {
    // ignore
  }
  return {
    backend: dir ? 'OPFS' : 'IndexedDB',
    usageBytes,
    quotaBytes,
  };
}

export async function listStoredModels(): Promise<StoredModelMeta[]> {
  const list = await idbGetAll<StoredModelMeta>(STORE_META);
  return list.sort((a, b) => b.uploadedAt - a.uploadedAt);
}

export async function getStoredModelMeta(id: string): Promise<StoredModelMeta | undefined> {
  return idbGet<StoredModelMeta>(STORE_META, id);
}

export async function loadModelBytes(id: string): Promise<Uint8Array> {
  const bytes = await readBlob(`${id}.bin`);
  if (!bytes) {
    throw new Error(`브라우저 저장소에서 모델 파일(${id})을 찾을 수 없습니다. 다시 등록해 주세요.`);
  }
  return bytes;
}

export async function deleteStoredModel(id: string): Promise<void> {
  await deleteBlob(`${id}.bin`);
  await idbDelete(STORE_META, id);
}

/**
 * Import a Miai `.safetensors` (or `.mikiri`) file into the local browser vault.
 */
export async function importMiaiModelFile(file: File): Promise<StoredModelMeta> {
  if (file.size > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pkg = parseMikiriPackage(bytes);
  const manifest = pkg.manifest;
  const mode: GameMode = manifest.game === 'riichi_3p' ? '3p' : '4p';
  const release = String(manifest.release || file.name.replace(/\.(safetensors|mikiri)$/i, ''));
  const isH = /-H-/i.test(release) || /-H-/i.test(file.name);
  const bots = mode === '3p' ? ['B', 'A', 'C'] : isH ? ['H'] : ['B', 'A', 'C'];
  const hash = await sha256Hex(bytes);
  const id = `miai-${mode}${isH ? '-h' : ''}-${hash.slice(0, 10)}`;

  const meta: StoredModelMeta = {
    id,
    engine: 'miai',
    mode,
    label: release,
    version: release,
    encoding: manifest.encoding,
    fileName: file.name,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
    bots,
  };

  await writeBlob(`${id}.bin`, bytes);
  await idbPut(STORE_META, meta);
  return meta;
}

interface ExtractedPrismFiles {
  modelJsonText: string;
  policyJsonText?: string;
  weightsBytes: Uint8Array;
  sourceName: string;
}

function extractPrismFromZip(zipBytes: Uint8Array, fileName: string): ExtractedPrismFiles {
  if (zipBytes.byteLength > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 ZIP 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  // Guard against ZIP bombs: only inflate the 3 expected Prism files and bound uncompressed size
  const entries = unzipSync(zipBytes, {
    filter(file) {
      if (file.originalSize > MAX_MODEL_UPLOAD_BYTES) {
        throw new Error('ZIP 압축 해제 크기가 허용 한도(256MB)를 초과했습니다.');
      }
      return /(^|\/)(model\.json|policy\.json|weights\.bin)$/i.test(file.name);
    },
  });
  const keys = Object.keys(entries);

  const modelKey =
    keys.find((k) => /(^|\/)m0\/model\.json$/i.test(k)) ??
    keys.find((k) => /(^|\/)model\.json$/i.test(k));
  const weightsKey =
    keys.find((k) => /(^|\/)m0\/weights\.bin$/i.test(k)) ??
    keys.find((k) => /(^|\/)weights\.bin$/i.test(k));
  const policyKey = keys.find((k) => /(^|\/)policy\.json$/i.test(k));

  if (!modelKey || !weightsKey) {
    throw new Error(
      `Epsilon-Prism ZIP 안에 model.json 및 weights.bin 파일이 필요합니다. (발견된 파일: ${keys.slice(0, 8).join(', ')})`,
    );
  }
  if (entries[modelKey].byteLength > 4 * 1024 * 1024) {
    throw new Error('model.json 파일 크기가 허용 한도(4MB)를 초과했습니다.');
  }

  const dec = new TextDecoder('utf-8');
  return {
    modelJsonText: dec.decode(entries[modelKey]),
    policyJsonText: policyKey ? dec.decode(entries[policyKey]) : undefined,
    weightsBytes: entries[weightsKey],
    sourceName: fileName,
  };
}

async function extractPrismFromFileList(files: File[]): Promise<ExtractedPrismFiles> {
  const byPath = files.map((f) => ({
    file: f,
    rel: ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name).replace(/\\/g, '/'),
  }));

  const modelEntry =
    byPath.find((x) => /(^|\/)m0\/model\.json$/i.test(x.rel)) ??
    byPath.find((x) => /(^|\/)model\.json$/i.test(x.rel));
  const weightsEntry =
    byPath.find((x) => /(^|\/)m0\/weights\.bin$/i.test(x.rel)) ??
    byPath.find((x) => /(^|\/)weights\.bin$/i.test(x.rel));
  const policyEntry = byPath.find((x) => /(^|\/)policy\.json$/i.test(x.rel));

  if (!modelEntry || !weightsEntry) {
    throw new Error(
      'Epsilon-Prism 모델 폴더(또는 파일)에서 model.json과 weights.bin을 모두 선택해 주세요.',
    );
  }

  const rootName =
    byPath[0]?.rel.includes('/') ? byPath[0].rel.split('/')[0] : weightsEntry.file.name;

  return {
    modelJsonText: await modelEntry.file.text(),
    policyJsonText: policyEntry ? await policyEntry.file.text() : undefined,
    weightsBytes: new Uint8Array(await weightsEntry.file.arrayBuffer()),
    sourceName: rootName,
  };
}

function detectPrismMode(modelJson: Record<string, unknown>, sourceName: string): GameMode {
  const inputSchema = String(modelJson.inputSchema || '').trim().toLowerCase();
  if (PRISM_INPUT_SCHEMAS[inputSchema]) {
    return PRISM_INPUT_SCHEMAS[inputSchema];
  }
  const arch = String(modelJson.architecture || '').toLowerCase();
  if (arch.includes('v3') || /3p|sanma/i.test(sourceName)) {
    return '3p';
  }
  return '4p';
}

/**
 * Import an Epsilon-Prism model from either a `.zip` archive or a folder/multi-file selection
 * (`policy.json`, `m0/model.json`, `m0/weights.bin`).
 */
export async function importPrismModelFiles(files: File[]): Promise<StoredModelMeta> {
  if (!files.length) {
    throw new Error('업로드할 Epsilon-Prism 모델 파일이 없습니다.');
  }

  let extracted: ExtractedPrismFiles;
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
    const zipBytes = new Uint8Array(await files[0].arrayBuffer());
    extracted = extractPrismFromZip(zipBytes, files[0].name);
  } else {
    extracted = await extractPrismFromFileList(files);
  }

  let modelJson: Record<string, unknown>;
  try {
    modelJson = safeJsonParse<Record<string, unknown>>(extracted.modelJsonText);
  } catch {
    throw new Error('model.json 파싱에 실패했습니다.');
  }
  let policyJson: Record<string, unknown> | undefined;
  if (extracted.policyJsonText) {
    try {
      policyJson = safeJsonParse<Record<string, unknown>>(extracted.policyJsonText);
    } catch {
      policyJson = undefined;
    }
  }

  const arch = String(modelJson.architecture || '');
  if (arch !== 'epsilon-prism-v2' && arch !== 'epsilon-prism-v3') {
    throw new Error(`지원하지 않는 Epsilon-Prism 아키텍처입니다: ${arch || '(알 수 없음)'} (v2 / v3 지원)`);
  }

  const mode = detectPrismMode(modelJson, extracted.sourceName);
  const policyVer = policyJson?.version !== undefined ? `v${policyJson.version}` : '';
  const cleanName = extracted.sourceName.replace(/\.zip$/i, '');
  const version =
    mode === '3p'
      ? cleanName.includes('prism')
        ? cleanName
        : `epsilon-prism-3p-${policyVer || 'local'}`
      : cleanName.includes('prism')
        ? cleanName
        : `epsilon-prism-${policyVer || 'local'}`;

  const hash = await sha256Hex(extracted.weightsBytes);
  const id = `prism-${mode}-${hash.slice(0, 10)}`;

  const meta: StoredModelMeta = {
    id,
    engine: 'prism',
    mode,
    label: version,
    version,
    architecture: arch,
    fileName: extracted.sourceName,
    sizeBytes: extracted.weightsBytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
    modelJson,
    policyJson,
  };

  await writeBlob(`${id}.bin`, extracted.weightsBytes);
  await idbPut(STORE_META, meta);
  return meta;
}

/**
 * Import a PxR PyTorch `.pt` checkpoint (`pxr_7M_v1.2.pt`) into the local browser vault.
 */
export async function importPxrModelFile(file: File): Promise<StoredModelMeta> {
  if (file.size > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength < 64 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('유효한 PyTorch .pt 아카이브(ZIP) 파일이 아닙니다.');
  }
  // Inspect entry names without inflating giant tensor blobs (defends against ZIP bombs)
  let hasPkl = false;
  unzipSync(bytes, {
    filter(entry) {
      if (entry.originalSize > MAX_MODEL_UPLOAD_BYTES) {
        throw new Error('모델 아카이브 압축 해제 크기가 허용 한도를 초과했습니다.');
      }
      if (/(^|\/)data\.pkl$/i.test(entry.name)) {
        hasPkl = true;
      }
      return false;
    },
  });
  if (!hasPkl) {
    throw new Error('PxR .pt 파일 안에 data.pkl 항목이 없습니다.');
  }
  const cleanName = file.name.replace(/\.(pt|pth)$/i, '');
  const version = cleanName
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/[^a-z0-9.-]/g, '') || 'pxr-7m-v1.2';
  const hash = await sha256Hex(bytes);
  const id = `pxr-4p-${hash.slice(0, 10)}`;

  const meta: StoredModelMeta = {
    id,
    engine: 'pxr',
    mode: '4p',
    label: version === 'pxr-7m-v1.2' ? 'PxR 7M v1.2' : cleanName,
    version,
    architecture: 'pxr-7m',
    fileName: file.name,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
  };

  await writeBlob(`${id}.bin`, bytes);
  await idbPut(STORE_META, meta);
  return meta;
}

/**
 * Auto-detect and import one or more dropped/selected model files (Miai `.safetensors`, PxR `.pt`, or Prism `.zip`/folder).
 */
export async function importAnyModelFiles(files: File[]): Promise<StoredModelMeta[]> {
  if (!files.length) return [];
  const results: StoredModelMeta[] = [];

  const miaiFiles = files.filter((f) => /\.(safetensors|mikiri)$/i.test(f.name));
  const pxrFiles = files.filter((f) => /\.(pt|pth)$/i.test(f.name));
  const prismZips = files.filter((f) => /\.zip$/i.test(f.name));
  const otherFiles = files.filter(
    (f) =>
      !/\.(safetensors|mikiri)$/i.test(f.name) &&
      !/\.(pt|pth)$/i.test(f.name) &&
      !/\.zip$/i.test(f.name),
  );

  for (const mf of miaiFiles) {
    results.push(await importMiaiModelFile(mf));
  }
  for (const pf of pxrFiles) {
    results.push(await importPxrModelFile(pf));
  }
  for (const zf of prismZips) {
    results.push(await importPrismModelFiles([zf]));
  }
  if (otherFiles.length > 0) {
    results.push(await importPrismModelFiles(otherFiles));
  }
  return results;
}
