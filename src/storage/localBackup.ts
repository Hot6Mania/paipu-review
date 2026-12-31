/**
 * Full Local Data Backup & Restore (`.json`) for offline / non-logged-in users.
 *
 * Exports & restores:
 *  - Saved review library records (IndexedDB)
 *  - Bookmarks
 *  - Display name & platform nicknames
 *  - AI model colors, room review prefs, viewer HUD prefs, excluded stats
 */

import { saveTextDownloadFile } from '../native/androidBridge.ts';
import { isObject, safeJsonParse, sanitizeImportedReview } from '../parsers/sanitize.ts';
import { applyAiColorPrefs, getAiColorPrefs, type AiColorPrefs } from './aiColors.ts';
import { readStoredBookmarks, saveStoredBookmarks, type StoredBookmark } from './bookmarks.ts';
import { loadAllLibraryRecords, putRawLibraryRecord, type StoredReviewRecord } from './reviewLibrary.ts';
import { getRoomReviewPrefs, sanitizeRoomReviewPrefs, saveRoomReviewPrefs } from './roomReviewPrefs.ts';
import {
  exportCompactScenarios,
  mergeExternalScenarios,
  type CompactScenarioHistoryEntry,
  type CompactScenarioPresetEntry,
} from './savedScenarios.ts';
import {
  dedupeEntries,
  getUserDisplayName,
  getUserNicknameEntries,
  normalizeNicknamePlatform,
  saveUserNicknameEntries,
  setUserDisplayName,
  type NicknameEntry,
} from './userProfile.ts';

export const BACKUP_SCHEMA = 'paipu-backup-v1';
const MAX_BACKUP_BYTES = 128 * 1024 * 1024;

export interface LocalBackupPayload {
  schema: typeof BACKUP_SCHEMA;
  exportedAt: number;
  reviews: StoredReviewRecord[];
  bookmarks: StoredBookmark[];
  displayName: string;
  nicknameEntries: NicknameEntry[];
  aiColors: AiColorPrefs;
  roomReviewPrefs: ReturnType<typeof getRoomReviewPrefs>;
  scenarioHistory?: CompactScenarioHistoryEntry[];
  savedScenarios?: CompactScenarioPresetEntry[];
}

export interface LocalBackupRestoreReport {
  reviewsRestored: number;
  reviewsSkipped: number;
  bookmarksMerged: number;
  nicknamesMerged: number;
  scenariosMerged: number;
}

export async function exportLocalBackupPayload(): Promise<LocalBackupPayload> {
  const reviews = await loadAllLibraryRecords();
  const sc = exportCompactScenarios();
  return {
    schema: BACKUP_SCHEMA,
    exportedAt: Date.now(),
    reviews,
    bookmarks: readStoredBookmarks(),
    displayName: getUserDisplayName(),
    nicknameEntries: getUserNicknameEntries(),
    aiColors: getAiColorPrefs(),
    roomReviewPrefs: getRoomReviewPrefs(),
    ...(sc.history.length > 0 ? { scenarioHistory: sc.history } : {}),
    ...(sc.saved.length > 0 ? { savedScenarios: sc.saved } : {}),
  };
}

export async function downloadLocalBackupFile(): Promise<{ fileName: string; reviewCount: number }> {
  const payload = await exportLocalBackupPayload();
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const fileName = `paipu-review-backup-${stamp}.json`;
  const json = JSON.stringify(payload, null, 2);
  await saveTextDownloadFile(fileName, json, 'application/json;charset=utf-8');
  return { fileName, reviewCount: payload.reviews.length };
}

export async function importLocalBackupText(rawText: string): Promise<LocalBackupRestoreReport> {
  if (rawText.length > MAX_BACKUP_BYTES) {
    throw new Error('백업 파일 크기가 허용 한도(128MB)를 초과했습니다.');
  }
  let parsed: unknown;
  try {
    parsed = safeJsonParse<unknown>(rawText);
  } catch {
    throw new Error('유효한 JSON 백업 파일이 아닙니다.');
  }
  if (!isObject(parsed) || parsed.schema !== BACKUP_SCHEMA) {
    throw new Error(`paipu-review 백업 파일 형식이 아닙니다. (필요: ${BACKUP_SCHEMA})`);
  }

  let reviewsRestored = 0;
  let reviewsSkipped = 0;
  if (Array.isArray(parsed.reviews)) {
    const existing = await loadAllLibraryRecords();
    const existingIds = new Set(existing.map((r) => r.id));
    for (const rawRec of parsed.reviews.slice(0, 2000)) {
      if (!isObject(rawRec) || !isObject(rawRec.payload) || typeof rawRec.id !== 'string' || !rawRec.id) {
        reviewsSkipped++;
        continue;
      }
      if (existingIds.has(rawRec.id)) {
        reviewsSkipped++;
        continue;
      }
      try {
        const cleanPayload = sanitizeImportedReview(rawRec.payload);
        if (!cleanPayload) {
          reviewsSkipped++;
          continue;
        }
        const rec: StoredReviewRecord = {
          id: rawRec.id.slice(0, 160),
          paipu_id: cleanPayload.paipu_id,
          source_name: String(rawRec.source_name || cleanPayload.source_name || cleanPayload.paipu_id).slice(0, 200),
          paipu_url: cleanPayload.paipu_url,
          mode: cleanPayload.mode,
          round_type: cleanPayload.round_type,
          engine: cleanPayload.engine,
          model_version: cleanPayload.model_version,
          seat_names: cleanPayload.seats.map((s) => s.nickname || ''),
          round_count: cleanPayload.rounds.length,
          focus_seat: Number.isInteger(Number(rawRec.focus_seat)) ? Number(rawRec.focus_seat) : 0,
          created_at: Number.isFinite(Number(rawRec.created_at)) ? Number(rawRec.created_at) : Date.now(),
          payload: cleanPayload,
        };
        await putRawLibraryRecord(rec);
        existingIds.add(rec.id);
        reviewsRestored++;
      } catch {
        reviewsSkipped++;
      }
    }
  }

  let bookmarksMerged = 0;
  if (Array.isArray(parsed.bookmarks)) {
    const curBms = readStoredBookmarks();
    const bmKey = (b: StoredBookmark) =>
      JSON.stringify([b.scope || 'moment', b.paipu_id, b.round_idx ?? 0, b.step_idx ?? 0, b.seat_id ?? 0]);
    const map = new Map<string, StoredBookmark>(curBms.map((b) => [bmKey(b), b]));
    for (const rawBm of parsed.bookmarks.slice(0, 2000)) {
      if (!isObject(rawBm) || typeof rawBm.paipu_id !== 'string') continue;
      const bm = rawBm as unknown as StoredBookmark;
      const k = bmKey(bm);
      if (!map.has(k)) {
        map.set(k, bm);
        bookmarksMerged++;
      }
    }
    if (bookmarksMerged > 0) {
      saveStoredBookmarks(Array.from(map.values()), 'sync');
    }
  }

  let nicknamesMerged = 0;
  if (Array.isArray(parsed.nicknameEntries)) {
    const cur = getUserNicknameEntries();
    const incoming: NicknameEntry[] = [];
    for (const item of parsed.nicknameEntries.slice(0, 200)) {
      if (!isObject(item) || typeof item.name !== 'string') continue;
      const name = item.name.trim().slice(0, 40);
      if (!name) continue;
      incoming.push({ name, platform: normalizeNicknamePlatform(item.platform) });
    }
    const merged = dedupeEntries([...cur, ...incoming]);
    nicknamesMerged = Math.max(0, merged.length - cur.length);
    if (nicknamesMerged > 0) {
      saveUserNicknameEntries(merged, true);
    }
  }

  if (typeof parsed.displayName === 'string' && parsed.displayName.trim() && !getUserDisplayName()) {
    setUserDisplayName(parsed.displayName.trim().slice(0, 32), Date.now(), true);
  }

  if (isObject(parsed.aiColors)) {
    applyAiColorPrefs({ ...getAiColorPrefs(), ...(parsed.aiColors as Partial<AiColorPrefs>) }, true);
  }

  if (isObject(parsed.roomReviewPrefs)) {
    saveRoomReviewPrefs(sanitizeRoomReviewPrefs(parsed.roomReviewPrefs), Date.now(), true);
  }

  let scenariosMerged = 0;
  if (Array.isArray(parsed.scenarioHistory) || Array.isArray(parsed.savedScenarios)) {
    const res = mergeExternalScenarios(
      {
        history: Array.isArray(parsed.scenarioHistory) ? parsed.scenarioHistory : undefined,
        saved: Array.isArray(parsed.savedScenarios) ? parsed.savedScenarios : undefined,
      },
      false,
    );
    scenariosMerged = res.historyMerged + res.savedMerged;
  }

  return { reviewsRestored, reviewsSkipped, bookmarksMerged, nicknamesMerged, scenariosMerged };
}
