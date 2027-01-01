/**
 * Browser-local Model Vault powered by Origin Private File System (OPFS)
 * with automatic IndexedDB fallback for browsers without writable OPFS.
 *
 * Supported model families (all 100% local, zero untrusted code execution):
 *  - Miai / Mikiri (`.safetensors` / `.mikiri`, direct or inside `.zip` / folder)
 *  - Epsilon-Prism (`model.json` + `weights.bin`, direct folder or nested `.zip`)
 *  - PxR (`pxr-mahjong` PyTorch `.pt` / `.pth` verified via state_dict whitelist)
 *  - User Custom ONNX AI (`paipu-onnx-v1`: `.onnx` or `manifest.json` + `model.onnx` in `.zip` / folder)
 */

import { unzipSync } from 'fflate';
import { CUSTOM_ONNX_SCHEMA } from '../engines/customOnnxFeatures.ts';
import { validateCustomOnnxModelBytes } from '../engines/customOnnxRunner.ts';
import { parseMikiriPackage } from '../engines/mikiri/safetensors.ts';
import type { GameMode, StoredModelMeta } from '../engines/types.ts';
import { isObject, isShortText, MAX_MODEL_UPLOAD_BYTES, safeJsonParse } from '../parsers/sanitize.ts';
import { registerCustomModelColor, removeCustomModelColor } from './aiColors.ts';

const DB_NAME = 'paipu-review-model-vault';
const DB_VERSION = 1;
const STORE_META = 'model_meta';
const STORE_BLOBS = 'model_blobs';
const OPFS_DIR = 'paipu-review-models';
const MAX_CUSTOM_ONNX_BYTES = 128 * 1024 * 1024;
const MAX_PKL_BYTES = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;

/** Public `ShintaroMinami/pxr-mahjong` required state_dict keys. */
const PXR_REQUIRED_KEYS = ['rd.a_q.weight', 'rd.a_kv.weight', 'rd.px.weight'] as const;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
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
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('모델 저장소 변경이 취소되었습니다.'));
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('모델 저장소 변경이 취소되었습니다.'));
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

async function readBlob(key: string, expected: number): Promise<Uint8Array | null> {
  const dir = await getOpfsDir();
  if (dir) {
    try {
      const fh = await dir.getFileHandle(key);
      const file = await fh.getFile();
      if (file.size === expected) return new Uint8Array(await file.arrayBuffer());
    } catch {
      // Check IndexedDB fallback
    }
  }
  const buf = await idbGet<ArrayBuffer | Uint8Array>(STORE_BLOBS, key);
  if (!buf || buf.byteLength !== expected) return null;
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
  const meta = await getStoredModelMeta(id);
  if (
    !meta ||
    !Number.isSafeInteger(meta.sizeBytes) ||
    meta.sizeBytes < 1 ||
    meta.sizeBytes > MAX_MODEL_UPLOAD_BYTES ||
    !/^[a-f0-9]{64}$/.test(meta.sha256)
  ) {
    throw new Error('로컬 모델 정보를 확인할 수 없습니다. 다시 등록해 주세요.');
  }
  const bytes = await readBlob(`${id}.bin`, meta.sizeBytes);
  if (!bytes || (await sha256Hex(bytes)) !== meta.sha256) {
    throw new Error(`브라우저에 저장한 모델 파일(${id})의 크기와 해시를 확인할 수 없습니다. 다시 등록해 주세요.`);
  }
  return bytes;
}

export async function deleteStoredModel(id: string): Promise<void> {
  const meta = await getStoredModelMeta(id).catch(() => undefined);
  await deleteBlob(`${id}.bin`);
  await idbDelete(STORE_META, id);
  if (meta?.engine === 'custom') {
    removeCustomModelColor(meta.version);
  }
}

function cleanDisplayText(raw: unknown, maxLen: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function slugifyCustomId(raw: string): string {
  const s = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return s || 'onnx-ai';
}

/**
 * Import a Miai `.safetensors` (or `.mikiri`) byte buffer into the local browser vault.
 */
export async function importMiaiModelBytes(bytes: Uint8Array, fileName: string): Promise<StoredModelMeta> {
  if (bytes.byteLength > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  const pkg = parseMikiriPackage(bytes);
  const manifest = pkg.manifest;
  const mode: GameMode = manifest.game === 'riichi_3p' ? '3p' : '4p';
  const release = cleanDisplayText(
    manifest.release || fileName.replace(/\.(safetensors|mikiri)$/i, ''),
    80,
  );
  if (!release || !isShortText(release, 80)) throw new Error('모델 이름은 80자 이하여야 합니다.');
  const isH = /-H-/i.test(release) || /-H-/i.test(fileName);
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
    fileName,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
    bots,
  };

  await writeBlob(`${id}.bin`, bytes);
  await idbPut(STORE_META, meta);
  return meta;
}

/**
 * Import a Miai `.safetensors` (or `.mikiri`) file into the local browser vault.
 */
export async function importMiaiModelFile(file: File): Promise<StoredModelMeta> {
  if (file.size > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  return importMiaiModelBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

interface ExtractedPrismFiles {
  modelJsonText: string;
  policyJsonText?: string;
  weightsBytes: Uint8Array;
  sourceName: string;
}

export function detectPrismMode(model: unknown): GameMode {
  if (isObject(model) && isObject(model.shape)) {
    const s = model.shape;
    const width = (n: unknown, max: number) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max;
    if (
      model.architecture === 'epsilon-prism-v4' &&
      model.inputSchema === 'b65c2bd1c1cd7181'
    ) {
      if (
        !width(s.networks, 16) ||
        !width(s.depth, 32) ||
        !width(s.ffn, 8192) ||
        Number(s.ffn) % 64 ||
        !width(s.candidate, 8192) ||
        Number(s.candidate) % 64 ||
        !width(s.product, 8192) ||
        Number(s.product) % 128 ||
        !width(s.river, 8192) ||
        Number(s.river) % 16
      ) {
        throw new Error('Prism v4 모델 차원 오류');
      }
      return '4p';
    }
    const typed =
      s.typed == null ||
      (isObject(s.typed) &&
        typeof s.typed.reread === 'boolean' &&
        [s.typed.tile, s.typed.context, s.typed.candidate].every((v) => width(v, 8192)));
    if (
      !typed ||
      !width(s.depth, 32) ||
      s.depth === 1 ||
      !width(s.hidden, 2048) ||
      Number(s.hidden) % 32 ||
      !width(s.gate, 8192) ||
      !width(s.ffn, 8192) ||
      (s.frontier !== undefined && s.frontier !== false)
    ) {
      throw new Error('Prism 모델 차원 오류');
    }
    if (
      model.architecture === 'epsilon-prism-v2' &&
      model.inputSchema === 'eeeb4f583cd2b92a' &&
      model.headSchema === '391be70aa4a7bf7b'
    ) {
      return '4p';
    }
    if (
      model.architecture === 'epsilon-prism-v3' &&
      model.inputSchema === 'f22b982987b2d084' &&
      model.headSchema === '396d676ebb8abdb3'
    ) {
      return '3p';
    }
  }
  throw new Error('지원하지 않는 Prism 모델 규격입니다.');
}

async function persistPrismExtracted(extracted: ExtractedPrismFiles): Promise<StoredModelMeta> {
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

  const mode = detectPrismMode(modelJson);
  const arch = String(modelJson.architecture);
  const policyVer = policyJson?.version !== undefined ? `v${policyJson.version}` : '';
  const cleanName = cleanDisplayText(extracted.sourceName.replace(/\.zip$/i, ''), 70);

  let version: string;
  let label: string;
  if (arch === 'epsilon-prism-v4') {
    const lowName = cleanName.toLowerCase();
    const rewardUnit =
      isObject(modelJson.reward) && typeof modelJson.reward.unit === 'string'
        ? modelJson.reward.unit.toUpperCase()
        : '';
    const style =
      lowName.includes('attack') || rewardUnit === 'POINTS'
        ? 'attack'
        : lowName.includes('defence') || lowName.includes('defense') || rewardUnit === 'TENHOU_PT'
          ? 'defence'
          : 'balance';
    version = `epsilon-prism-v4-${style}`;
    label =
      style === 'attack'
        ? 'Prism 4.0 · Attack'
        : style === 'defence'
          ? 'Prism 4.0 · Defense'
          : 'Prism 4.0 · Balance';
  } else {
    version =
      mode === '3p'
        ? cleanName.includes('prism')
          ? cleanName
          : `epsilon-prism-3p-${policyVer || 'local'}`
        : cleanName.includes('prism')
          ? cleanName
          : `epsilon-prism-${policyVer || 'local'}`;
    label =
      mode === '3p'
        ? 'Prism 3P'
        : version.toLowerCase().includes('v760')
          ? 'Prism 3.0'
          : version;
  }

  if (!isShortText(version, 80)) throw new Error('모델 이름은 80자 이하여야 합니다.');
  const hash = await sha256Hex(extracted.weightsBytes);
  const id = `prism-${mode}-${hash.slice(0, 10)}`;

  const meta: StoredModelMeta = {
    id,
    engine: 'prism',
    mode,
    label,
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

  const jsonSize = modelEntry.file.size + (policyEntry?.file.size ?? 0);
  if (
    !modelEntry.file.size ||
    !weightsEntry.file.size ||
    modelEntry.file.size > MAX_JSON_BYTES ||
    (policyEntry?.file.size ?? 0) > MAX_JSON_BYTES ||
    weightsEntry.file.size > MAX_MODEL_UPLOAD_BYTES - jsonSize
  ) {
    throw new Error('선택한 모델 폴더의 파일 크기가 허용 범위를 벗어났습니다.');
  }
  const rootName = byPath[0]?.rel.includes('/') ? byPath[0].rel.split('/')[0] : weightsEntry.file.name;

  return {
    modelJsonText: await modelEntry.file.text(),
    policyJsonText: policyEntry ? await policyEntry.file.text() : undefined,
    weightsBytes: new Uint8Array(await weightsEntry.file.arrayBuffer()),
    sourceName: rootName,
  };
}

/**
 * Import an Epsilon-Prism model from either a `.zip` archive or a folder/multi-file selection.
 */
export async function importPrismModelFiles(files: File[]): Promise<StoredModelMeta> {
  if (!files.length) {
    throw new Error('업로드할 Epsilon-Prism 모델 파일이 없습니다.');
  }
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) {
    const imported = await importZipArchive(new Uint8Array(await files[0].arrayBuffer()), files[0].name);
    const prism = imported.find((m) => m.engine === 'prism');
    if (!prism) {
      throw new Error('ZIP 파일 안에 유효한 Epsilon-Prism 모델(model.json + weights.bin)이 없습니다.');
    }
    return prism;
  }
  const extracted = await extractPrismFromFileList(files);
  return persistPrismExtracted(extracted);
}

/**
 * Strictly validates that a PyTorch `.pt`/`.pth` ZIP archive matches the public
 * `ShintaroMinami/pxr-mahjong` state_dict whitelist before registration.
 */
export function verifyPxrCheckpointBytes(bytes: Uint8Array): void {
  if (bytes.byteLength < 64 || bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('유효한 PyTorch .pt 아카이브(ZIP) 파일이 아닙니다.');
  }
  let pklEntryName = '';
  let pklBytes: Uint8Array | null = null;
  const extracted = unzipSync(bytes, {
    filter(entry) {
      if (entry.originalSize > MAX_MODEL_UPLOAD_BYTES) {
        throw new Error('모델 아카이브 압축 해제 크기가 허용 한도를 초과했습니다.');
      }
      if (!pklEntryName && /(^|\/)data\.pkl$/i.test(entry.name)) {
        if (entry.originalSize <= 0 || entry.originalSize > MAX_PKL_BYTES) {
          throw new Error('체크포인트 메타데이터(data.pkl) 크기가 허용 범위를 벗어났습니다.');
        }
        pklEntryName = entry.name;
        return true;
      }
      return false;
    },
  });

  if (!pklEntryName || !extracted[pklEntryName]) {
    throw new Error('PxR .pt 파일 안에 data.pkl 항목이 없습니다.');
  }
  pklBytes = extracted[pklEntryName];

  // Decode pickle bytes as latin1 to inspect ASCII tensor key names without executing pickle opcodes.
  let pklLatin1 = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < pklBytes.length; i += chunkSize) {
    pklLatin1 += String.fromCharCode(...pklBytes.subarray(i, Math.min(i + chunkSize, pklBytes.length)));
  }

  const missingKeys = PXR_REQUIRED_KEYS.filter((k) => !pklLatin1.includes(k));
  if (missingKeys.length > 0) {
    throw new Error(
      '이 .pt/.pth 파일은 내장된 PxR(pxr-mahjong) 모델 구조와 호환되지 않습니다. ' +
        '다른 구조의 PyTorch 모델은 paipu-onnx-v1 규격의 ONNX 파일로 내보낸 뒤 등록해 주세요.',
    );
  }
}

/**
 * Import a verified PxR PyTorch `.pt` checkpoint byte buffer into the local browser vault.
 */
export async function importPxrModelBytes(bytes: Uint8Array, fileName: string): Promise<StoredModelMeta> {
  if (bytes.byteLength > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  verifyPxrCheckpointBytes(bytes);

  const cleanName = cleanDisplayText(fileName.replace(/\.(pt|pth)$/i, ''), 70);
  const version =
    cleanName
      .toLowerCase()
      .replace(/_/g, '-')
      .replace(/[^a-z0-9.-]/g, '') || 'pxr-7m-v1.2';
  const hash = await sha256Hex(bytes);
  if (!isShortText(version, 80)) throw new Error('모델 이름은 80자 이하여야 합니다.');
  const id = `pxr-4p-${hash.slice(0, 10)}`;

  const meta: StoredModelMeta = {
    id,
    engine: 'pxr',
    mode: '4p',
    label: version === 'pxr-7m-v1.2' ? 'PxR 7M v1.2' : cleanName,
    version,
    architecture: 'pxr-7m',
    fileName,
    sizeBytes: bytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
  };

  await writeBlob(`${id}.bin`, bytes);
  await idbPut(STORE_META, meta);
  return meta;
}

/**
 * Import a PxR PyTorch `.pt` checkpoint file into the local browser vault.
 */
export async function importPxrModelFile(file: File): Promise<StoredModelMeta> {
  if (file.size > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }
  return importPxrModelBytes(new Uint8Array(await file.arrayBuffer()), file.name);
}

export interface CustomOnnxManifest {
  schema: typeof CUSTOM_ONNX_SCHEMA;
  name: string;
  version?: string;
  mode?: GameMode;
  author?: string;
  description?: string;
  temperature?: number;
  color?: string;
}

export function parseCustomOnnxManifest(rawText: string): CustomOnnxManifest {
  let obj: unknown;
  try {
    obj = safeJsonParse<unknown>(rawText);
  } catch {
    throw new Error('manifest.json JSON 형식이 올바르지 않습니다.');
  }
  if (!isObject(obj)) throw new Error('manifest.json은 JSON 객체여야 합니다.');
  if (obj.schema !== CUSTOM_ONNX_SCHEMA) {
    throw new Error(`지원하지 않는 커스텀 모델 스키마입니다. (필요: "${CUSTOM_ONNX_SCHEMA}")`);
  }
  const name = cleanDisplayText(obj.name, 48);
  if (!name) throw new Error('manifest.json에 모델 이름(name)이 필요합니다.');
  const modeRaw = String(obj.mode || '4p').toLowerCase();
  if (modeRaw !== '4p' && modeRaw !== '3p') {
    throw new Error('manifest.json의 mode는 "4p" 또는 "3p"여야 합니다.');
  }
  const versionRaw = cleanDisplayText(obj.version, 40);
  const author = cleanDisplayText(obj.author, 40) || undefined;
  const description = cleanDisplayText(obj.description, 160) || undefined;
  const tempNum = obj.temperature !== undefined ? Number(obj.temperature) : 1.0;
  const temperature = Number.isFinite(tempNum) && tempNum >= 0.05 && tempNum <= 10 ? tempNum : 1.0;
  const colorRaw = typeof obj.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.color.trim())
    ? obj.color.trim().toLowerCase()
    : undefined;

  return {
    schema: CUSTOM_ONNX_SCHEMA,
    name,
    version: versionRaw || undefined,
    mode: modeRaw,
    author,
    description,
    temperature,
    color: colorRaw,
  };
}

/**
 * Import a user-created ONNX mahjong AI (`paipu-onnx-v1`) after strict security & schema checks.
 */
export async function importCustomOnnxModelBytes(
  onnxBytes: Uint8Array,
  fileName: string,
  manifest?: CustomOnnxManifest,
): Promise<StoredModelMeta> {
  if (!onnxBytes.byteLength || onnxBytes.byteLength > MAX_CUSTOM_ONNX_BYTES) {
    throw new Error('커스텀 ONNX 모델 크기는 1B ~ 128MB 사이여야 합니다.');
  }

  const hash = await sha256Hex(onnxBytes);
  const mode: GameMode = manifest?.mode ?? '4p';
  const rawBaseName = cleanDisplayText(
    manifest?.name || fileName.replace(/\.onnx$/i, ''),
    48,
  );
  const displayName = rawBaseName || `Custom AI ${hash.slice(0, 6)}`;
  const slug = slugifyCustomId(manifest?.version ? `${displayName}-${manifest.version}` : displayName);
  const version = `custom-${slug}`;
  const id = `custom-${mode}-${hash.slice(0, 10)}`;

  // Compile & smoke-test inside isolated ONNX Web Worker before persisting!
  await validateCustomOnnxModelBytes(onnxBytes, id);

  // Auto-recommend a visually distinct color (or honor valid manifest hex)
  const assignedColor = registerCustomModelColor(version, manifest?.color);

  const meta: StoredModelMeta = {
    id,
    engine: 'custom',
    mode,
    label: displayName,
    version,
    architecture: CUSTOM_ONNX_SCHEMA,
    fileName,
    sizeBytes: onnxBytes.byteLength,
    sha256: hash,
    uploadedAt: Date.now(),
    author: manifest?.author,
    description: manifest?.description,
    temperature: manifest?.temperature ?? 1.0,
    customColor: assignedColor,
  };

  await writeBlob(`${id}.bin`, onnxBytes);
  await idbPut(STORE_META, meta);
  return meta;
}

/**
 * Recursively scans a `.zip` archive and automatically detects & imports any
 * supported model packages inside:
 *  - Miai/Mikiri `.safetensors` / `.mikiri`
 *  - Epsilon-Prism `model.json` + `weights.bin` (+ optional `policy.json`) at any folder depth
 *  - PxR `.pt` / `.pth` (verified via whitelist)
 *  - User Custom ONNX (`paipu-onnx-v1`: `.onnx` + optional `manifest.json`)
 */
export async function importZipArchive(
  zipBytes: Uint8Array,
  zipFileName: string,
): Promise<StoredModelMeta[]> {
  if (zipBytes.byteLength > MAX_MODEL_UPLOAD_BYTES) {
    throw new Error('모델 ZIP 파일 크기가 허용 한도(256MB)를 초과했습니다.');
  }

  // Pass 1: inspect directory headers only (zero inflation) to discover contents safely
  interface ZipEntryInfo {
    name: string;
    size: number;
  }
  const allEntries: ZipEntryInfo[] = [];
  unzipSync(zipBytes, {
    filter(file) {
      if (allEntries.length < 4096 && !file.name.endsWith('/')) {
        allEntries.push({ name: file.name.replace(/\\/g, '/'), size: file.originalSize });
      }
      return false;
    },
  });

  if (allEntries.length === 0) {
    throw new Error(`ZIP 파일(${zipFileName})이 비어 있습니다.`);
  }

  const wanted = new Set<string>();
  const miaiNames: string[] = [];
  const ptNames: string[] = [];
  const onnxNames: string[] = [];
  const manifestNames: string[] = [];
  let prismModelName = '';
  let prismWeightsName = '';
  let prismPolicyName = '';

  for (const e of allEntries) {
    const low = e.name.toLowerCase();
    if (low.includes('__macosx/') || low.split('/').some((seg) => seg.startsWith('._'))) continue;

    if (/\.(safetensors|mikiri)$/i.test(e.name)) {
      miaiNames.push(e.name);
      wanted.add(e.name);
    } else if (/\.(pt|pth)$/i.test(e.name)) {
      ptNames.push(e.name);
      wanted.add(e.name);
    } else if (/\.onnx$/i.test(e.name)) {
      onnxNames.push(e.name);
      wanted.add(e.name);
    } else if (/(^|\/)manifest\.json$/i.test(e.name)) {
      manifestNames.push(e.name);
      wanted.add(e.name);
    } else if (/(^|\/)m0\/model\.json$/i.test(e.name)) {
      prismModelName = e.name;
    } else if (!prismModelName && /(^|\/)model\.json$/i.test(e.name)) {
      prismModelName = e.name;
    } else if (/(^|\/)m0\/weights\.bin$/i.test(e.name)) {
      prismWeightsName = e.name;
    } else if (!prismWeightsName && /(^|\/)weights\.bin$/i.test(e.name)) {
      prismWeightsName = e.name;
    } else if (/(^|\/)policy\.json$/i.test(e.name)) {
      prismPolicyName = e.name;
    }
  }

  const hasPrismPair = Boolean(prismModelName && prismWeightsName);
  if (hasPrismPair) {
    wanted.add(prismModelName);
    wanted.add(prismWeightsName);
    if (prismPolicyName) wanted.add(prismPolicyName);
  }

  if (wanted.size === 0) {
    const sample = allEntries
      .map((e) => e.name.split('/').pop() || e.name)
      .filter(Boolean)
      .slice(0, 6);
    throw new Error(
      `지원되는 모델 파일을 ZIP에서 찾지 못했습니다. (내부 파일 예시: ${sample.join(', ') || '없음'}) — ` +
        'Miai(.safetensors), Epsilon-Prism(model.json+weights.bin), PxR(.pt), 커스텀 ONNX(paipu-onnx-v1 .onnx)를 지원합니다.',
    );
  }

  // Pass 2: strictly bounded inflation of only selected files (ZIP bomb guard)
  let totalSize = 0;
  const expectedSizes = new Map<string, number>();
  const inflated = unzipSync(zipBytes, {
    filter(file) {
      const norm = file.name.replace(/\\/g, '/');
      if (!wanted.has(norm)) return false;
      const limit = /\.json$/i.test(norm) ? MAX_JSON_BYTES : MAX_MODEL_UPLOAD_BYTES;
      if (
        expectedSizes.size >= 32 ||
        expectedSizes.has(file.name) ||
        !Number.isSafeInteger(file.originalSize) ||
        file.originalSize <= 0 ||
        file.originalSize > limit ||
        file.originalSize > MAX_MODEL_UPLOAD_BYTES - totalSize ||
        (file.compression === 0 && file.size !== file.originalSize)
      ) {
        throw new Error('ZIP 항목 수, 용량 제한(256MB) 또는 중복 파일을 확인해 주세요.');
      }
      totalSize += file.originalSize;
      expectedSizes.set(file.name, file.originalSize);
      return true;
    },
  });

  const byNorm = new Map<string, Uint8Array>();
  for (const [origKey, size] of expectedSizes) {
    const data = inflated[origKey];
    if (!data || data.byteLength !== size) {
      throw new Error('압축 해제한 모델 파일의 길이가 손상되었습니다.');
    }
    byNorm.set(origKey.replace(/\\/g, '/'), data);
  }

  const results: StoredModelMeta[] = [];
  const errors: string[] = [];
  const dec = new TextDecoder('utf-8');

  for (const name of miaiNames) {
    const buf = byNorm.get(name);
    if (!buf) continue;
    try {
      results.push(await importMiaiModelBytes(buf, name.split('/').pop() || name));
    } catch (e) {
      errors.push(`${name.split('/').pop()}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (hasPrismPair) {
    const mBuf = byNorm.get(prismModelName);
    const wBuf = byNorm.get(prismWeightsName);
    const pBuf = prismPolicyName ? byNorm.get(prismPolicyName) : undefined;
    if (mBuf && wBuf) {
      try {
        results.push(
          await persistPrismExtracted({
            modelJsonText: dec.decode(mBuf),
            policyJsonText: pBuf ? dec.decode(pBuf) : undefined,
            weightsBytes: wBuf,
            sourceName: zipFileName,
          }),
        );
      } catch (e) {
        errors.push(`Prism(${zipFileName}): ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  for (const name of ptNames) {
    const buf = byNorm.get(name);
    if (!buf) continue;
    try {
      results.push(await importPxrModelBytes(buf, name.split('/').pop() || name));
    } catch (e) {
      errors.push(`${name.split('/').pop()}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  for (const name of onnxNames) {
    const buf = byNorm.get(name);
    if (!buf) continue;
    try {
      const dir = name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '';
      const matchedManifestKey =
        manifestNames.find((mk) => (mk.includes('/') ? mk.slice(0, mk.lastIndexOf('/')) : '') === dir) ??
        (onnxNames.length === 1 ? manifestNames[0] : undefined);
      const manifest = matchedManifestKey && byNorm.get(matchedManifestKey)
        ? parseCustomOnnxManifest(dec.decode(byNorm.get(matchedManifestKey)!))
        : undefined;
      results.push(await importCustomOnnxModelBytes(buf, name.split('/').pop() || name, manifest));
    } catch (e) {
      errors.push(`${name.split('/').pop()}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  if (results.length === 0) {
    throw new Error(errors[0] || `ZIP 파일(${zipFileName})에서 호환되는 모델을 등록하지 못했습니다.`);
  }
  return results;
}

/**
 * Auto-detect and import one or more dropped/selected model files, folders, or `.zip` archives:
 *  - Miai/Mikiri `.safetensors` / `.mikiri`
 *  - Epsilon-Prism `.zip` or folder (`model.json` + `weights.bin`)
 *  - PxR `.pt` / `.pth` (verified via whitelist)
 *  - User Custom ONNX (`paipu-onnx-v1`: `.onnx` + optional `manifest.json`)
 */
export async function importAnyModelFiles(files: File[]): Promise<StoredModelMeta[]> {
  if (!files.length) return [];
  const results: StoredModelMeta[] = [];
  const errors: string[] = [];

  const miaiFiles = files.filter((f) => /\.(safetensors|mikiri)$/i.test(f.name));
  const pxrFiles = files.filter((f) => /\.(pt|pth)$/i.test(f.name));
  const onnxFiles = files.filter((f) => /\.onnx$/i.test(f.name));
  const manifestFiles = files.filter((f) => /^manifest\.json$/i.test(f.name));
  const zipFiles = files.filter((f) => /\.zip$/i.test(f.name));
  const prismCandidates = files.filter((f) => /^(model\.json|policy\.json|weights\.bin)$/i.test(f.name));

  for (const mf of miaiFiles) {
    try {
      results.push(await importMiaiModelFile(mf));
    } catch (e) {
      errors.push(`${mf.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  for (const pf of pxrFiles) {
    try {
      results.push(await importPxrModelFile(pf));
    } catch (e) {
      errors.push(`${pf.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  for (const ofile of onnxFiles) {
    try {
      if (ofile.size > MAX_CUSTOM_ONNX_BYTES) {
        throw new Error('커스텀 ONNX 모델 크기가 128MB를 초과했습니다.');
      }
      const rel = ((ofile as File & { webkitRelativePath?: string }).webkitRelativePath || ofile.name).replace(/\\/g, '/');
      const dir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
      const matchedManifest =
        manifestFiles.find((mf) => {
          const mrel = ((mf as File & { webkitRelativePath?: string }).webkitRelativePath || mf.name).replace(/\\/g, '/');
          return (mrel.includes('/') ? mrel.slice(0, mrel.lastIndexOf('/')) : '') === dir;
        }) ?? (onnxFiles.length === 1 ? manifestFiles[0] : undefined);
      const manifest = matchedManifest ? parseCustomOnnxManifest(await matchedManifest.text()) : undefined;
      results.push(await importCustomOnnxModelBytes(new Uint8Array(await ofile.arrayBuffer()), ofile.name, manifest));
    } catch (e) {
      errors.push(`${ofile.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  for (const zf of zipFiles) {
    try {
      if (zf.size > MAX_MODEL_UPLOAD_BYTES) throw new Error('모델 ZIP 파일 크기가 허용 한도(256MB)를 초과했습니다.');
      const imported = await importZipArchive(new Uint8Array(await zf.arrayBuffer()), zf.name);
      results.push(...imported);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }

  if (prismCandidates.length > 0) {
    const hasModel = prismCandidates.some((f) => /^model\.json$/i.test(f.name));
    const hasWeights = prismCandidates.some((f) => /^weights\.bin$/i.test(f.name));
    if (hasModel && hasWeights) {
      try {
        results.push(await importPrismModelFiles(prismCandidates));
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    } else if (results.length === 0) {
      errors.push('Epsilon-Prism 등록에는 model.json과 weights.bin 파일이 모두 필요합니다.');
    }
  }

  if (results.length === 0) {
    throw new Error(
      errors[0] ||
        '지원되는 모델 파일을 찾지 못했습니다. Miai(.safetensors), Epsilon-Prism(ZIP/폴더), PxR(.pt), 커스텀 ONNX(paipu-onnx-v1 .onnx/.zip)를 올려주세요.',
    );
  }
  return results;
}
