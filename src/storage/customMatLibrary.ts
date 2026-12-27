/**
 * 100% Local Custom Table Mat Image Library (IndexedDB, zero server upload).
 * Images uploaded by the user stay permanently on this device until deleted,
 * even when switching between preset table colors and custom images.
 */

export interface LocalCustomMatItem {
  id: string;
  name: string;
  dataUrl: string;
  avgColor: string;
  createdAt: number;
}

const DB_NAME = 'paipu_custom_mat_lib_v1';
const STORE_NAME = 'images';
const LEGACY_IMG_KEY = 'pr_play_custom_mat_img_v1';
const LEGACY_AVG_KEY = 'pr_play_custom_mat_img_avg_v1';
const ACTIVE_ID_KEY = 'pr_play_active_mat_img_id_v1';
const FALLBACK_LIST_KEY = 'pr_play_custom_mat_lib_fb_v1';

let memoryFallback: LocalCustomMatItem[] | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
  });
}

function loadFallbackList(): LocalCustomMatItem[] {
  if (memoryFallback) return [...memoryFallback];
  try {
    const raw = localStorage.getItem(FALLBACK_LIST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryFallback = parsed.filter((x) => x && typeof x.id === 'string' && typeof x.dataUrl === 'string');
        return [...memoryFallback];
      }
    }
  } catch {
    // ignore
  }
  memoryFallback = [];
  return [];
}

function saveFallbackList(items: LocalCustomMatItem[]): void {
  memoryFallback = [...items];
  try {
    localStorage.setItem(FALLBACK_LIST_KEY, JSON.stringify(items));
  } catch {
    // quota exceeded: keep in memory for current session
  }
}

export function getSelectedCustomMatId(): string {
  try {
    return localStorage.getItem(ACTIVE_ID_KEY) || '';
  } catch {
    return '';
  }
}

export function setSelectedCustomMatId(id: string): void {
  try {
    if (id) localStorage.setItem(ACTIVE_ID_KEY, id);
    else localStorage.removeItem(ACTIVE_ID_KEY);
  } catch {
    // ignore
  }
}

async function migrateLegacySingleImageIfNeeded(existing: LocalCustomMatItem[]): Promise<LocalCustomMatItem[]> {
  if (existing.length > 0) return existing;
  try {
    const legacyUrl = localStorage.getItem(LEGACY_IMG_KEY) || '';
    if (!legacyUrl) return existing;
    const legacyAvg = localStorage.getItem(LEGACY_AVG_KEY) || '';
    const item = await addCustomMatImage({
      name: '내 탁자 이미지',
      dataUrl: legacyUrl,
      avgColor: /^#[0-9a-f]{6}$/i.test(legacyAvg) ? legacyAvg : '',
    });
    if (!getSelectedCustomMatId()) {
      setSelectedCustomMatId(item.id);
    }
    localStorage.removeItem(LEGACY_IMG_KEY);
    localStorage.removeItem(LEGACY_AVG_KEY);
    return [item];
  } catch {
    return existing;
  }
}

export async function listCustomMatImages(): Promise<LocalCustomMatItem[]> {
  let items: LocalCustomMatItem[] = [];
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      items = await new Promise<LocalCustomMatItem[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve((req.result as LocalCustomMatItem[]) || []);
      });
      db.close();
    } catch {
      items = loadFallbackList();
    }
  } else {
    items = loadFallbackList();
  }
  items = await migrateLegacySingleImageIfNeeded(items);
  return items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function addCustomMatImage(input: {
  name?: string;
  dataUrl: string;
  avgColor?: string;
}): Promise<LocalCustomMatItem> {
  const cleanName = (input.name || '').trim().slice(0, 40) || '내 탁자 이미지';
  const item: LocalCustomMatItem = {
    id: `mat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    dataUrl: input.dataUrl,
    avgColor: /^#[0-9a-f]{6}$/i.test(input.avgColor || '') ? String(input.avgColor) : '',
    createdAt: Date.now(),
  };
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(item);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return item;
    } catch {
      // fall through to localStorage/memory fallback
    }
  }
  const cur = loadFallbackList();
  cur.unshift(item);
  saveFallbackList(cur);
  return item;
}

export async function updateCustomMatImage(
  id: string,
  patch: Partial<Pick<LocalCustomMatItem, 'name' | 'avgColor'>>,
): Promise<void> {
  if (!id) return;
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(id);
        getReq.onerror = () => reject(getReq.error);
        getReq.onsuccess = () => {
          const prev = getReq.result as LocalCustomMatItem | undefined;
          if (!prev) return;
          const next: LocalCustomMatItem = {
            ...prev,
            name: patch.name !== undefined ? (patch.name.trim().slice(0, 40) || prev.name) : prev.name,
            avgColor: patch.avgColor !== undefined ? patch.avgColor : prev.avgColor,
          };
          store.put(next);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return;
    } catch {
      // fall through
    }
  }
  const cur = loadFallbackList();
  const idx = cur.findIndex((x) => x.id === id);
  if (idx >= 0) {
    cur[idx] = {
      ...cur[idx],
      name: patch.name !== undefined ? (patch.name.trim().slice(0, 40) || cur[idx].name) : cur[idx].name,
      avgColor: patch.avgColor !== undefined ? patch.avgColor : cur[idx].avgColor,
    };
    saveFallbackList(cur);
  }
}

export async function deleteCustomMatImage(id: string): Promise<void> {
  if (!id) return;
  if (getSelectedCustomMatId() === id) {
    setSelectedCustomMatId('');
  }
  if (hasIndexedDb()) {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return;
    } catch {
      // fall through
    }
  }
  const cur = loadFallbackList().filter((x) => x.id !== id);
  saveFallbackList(cur);
}
