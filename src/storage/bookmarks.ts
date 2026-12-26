import { normalizeLegacyBookmark, safeJsonParse, validBookmark } from '../parsers/sanitize.ts';

const KEY = 'holo_tracker_local_bookmarks_v1';

export interface StoredBookmark {
  id: string;
  paipu_id: string;
  round_idx?: number;
  step_idx?: number;
  seat_id?: number;
  scope?: string;
  created_at?: number;
  [key: string]: unknown;
}

function checkList(value: unknown): asserts value is StoredBookmark[] {
  if (!Array.isArray(value) || value.length > 10_000 || !value.every(validBookmark) ||
      new Set(value.map((bm) => bm.id)).size !== value.length) {
    throw new Error('북마크 형식 또는 중복 ID를 확인해 주세요. 기존 목록은 유지했습니다.');
  }
}

export function readStoredBookmarks(): StoredBookmark[] {
  const parsed = safeJsonParse<unknown>(localStorage.getItem(KEY) || '[]');
  if (!Array.isArray(parsed) || parsed.length > 10_000) throw new Error('북마크 목록 형식 오류');
  const items = parsed.map(normalizeLegacyBookmark);
  checkList(items);
  return items;
}

// Read-modify-write actions must finish before announcing the change. Remote merges must not echo.
export function saveStoredBookmarks(items: StoredBookmark[], source: 'local' | 'sync'): void {
  checkList(items);
  localStorage.setItem(KEY, JSON.stringify(items));
  if (source === 'local' && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-bookmarks-changed'));
  }
}

export function removeLocalBookmarkById(id: string): boolean {
  try {
    const items = readStoredBookmarks();
    const index = items.findIndex((bm) => bm.id === id && bm.scope !== 'game');
    if (index < 0) return false;
    items.splice(index, 1);
    saveStoredBookmarks(items, 'local');
    return true;
  } catch {
    return false;
  }
}
