/**
 * Lightweight, privacy-safe client diagnostic logger for Live AI Matches (`AI 대국`).
 *
 * - Keeps a bounded in-memory ring buffer and persists a compact mirror to `localStorage`
 *   so logs survive page reloads / app restarts after a freeze or crash.
 * - Captures only match mechanics, AI worker status, timings, and error strings
 *   (no player nicknames, accounts, emails, tokens, or external paipu URLs).
 */

export type LiveDiagLevel = 'info' | 'warn' | 'error';

export type LiveDiagCategory =
  | 'match'
  | 'turn'
  | 'human'
  | 'ai'
  | 'loop'
  | 'worker'
  | 'error';

export interface LiveDiagStateSnap {
  /** Round & honba, e.g. "E1.0" */
  r?: string;
  /** Phase: own_turn | reaction | round_end | match_end */
  p?: string;
  /** Current actor seat */
  a?: number;
  /** Human seat */
  h?: number;
  /** Length of current roundEvents */
  evN?: number;
  /** Remaining live wall tiles */
  w?: number;
  /** Active matchToken */
  t?: number;
}

export interface LiveDiagEntry {
  ts: number;
  lvl: LiveDiagLevel;
  cat: LiveDiagCategory;
  ev: string;
  msg?: string;
  st?: LiveDiagStateSnap;
}

export interface LiveDiagSessionMeta {
  sessionId: string;
  startedAt: number;
  mode: string;
  matchLength: string;
  humanSeat: number;
  tilt3d?: boolean;
  aiPace?: string;
  liveCoachMode?: string;
  seats: string[];
  coach?: string;
  appVersion?: string;
  platform?: string;
}

interface PersistedDiagState {
  v: 1;
  session: LiveDiagSessionMeta | null;
  entries: LiveDiagEntry[];
}

const STORAGE_KEY = 'pr_live_diag_log_v1';
const MAX_MEMORY_ENTRIES = 240;
const MAX_PERSIST_ENTRIES = 160;
const MAX_PERSIST_BYTES = 44 * 1024;
const MAX_MSG_LEN = 220;

let sessionMeta: LiveDiagSessionMeta | null = null;
let entries: LiveDiagEntry[] = [];
let hydrated = false;
let persistTimer: number | null = null;
let unloadBound = false;

function sanitizeMsg(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const text = String(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text) return undefined;
  return text.length > MAX_MSG_LEN ? `${text.slice(0, MAX_MSG_LEN - 1)}…` : text;
}

function hydrateIfNeeded(): void {
  if (hydrated) return;
  hydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedDiagState>;
    if (parsed && parsed.v === 1) {
      if (parsed.session && typeof parsed.session === 'object') {
        sessionMeta = parsed.session as LiveDiagSessionMeta;
      }
      if (Array.isArray(parsed.entries)) {
        entries = parsed.entries
          .filter(
            (e): e is LiveDiagEntry =>
              Boolean(e) &&
              typeof e === 'object' &&
              typeof e.ts === 'number' &&
              typeof e.ev === 'string',
          )
          .slice(-MAX_MEMORY_ENTRIES);
      }
    }
  } catch {
    // ignore corrupt storage
  }
}

function flushPersistNow(): void {
  if (persistTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (typeof localStorage === 'undefined') return;
  try {
    let slice = entries.slice(-MAX_PERSIST_ENTRIES);
    let json = JSON.stringify({ v: 1, session: sessionMeta, entries: slice } satisfies PersistedDiagState);
    while (json.length > MAX_PERSIST_BYTES && slice.length > 20) {
      slice = slice.slice(Math.ceil(slice.length / 4));
      json = JSON.stringify({ v: 1, session: sessionMeta, entries: slice } satisfies PersistedDiagState);
    }
    localStorage.setItem(STORAGE_KEY, json);
  } catch {
    // ignore quota errors
  }
}

function schedulePersist(urgent: boolean): void {
  if (typeof window === 'undefined') {
    flushPersistNow();
    return;
  }
  if (!unloadBound) {
    unloadBound = true;
    window.addEventListener('pagehide', flushPersistNow);
    window.addEventListener('beforeunload', flushPersistNow);
  }
  if (urgent) {
    if (persistTimer !== null) {
      window.clearTimeout(persistTimer);
      persistTimer = null;
    }
    flushPersistNow();
    return;
  }
  if (persistTimer !== null) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    flushPersistNow();
  }, 450);
}

export function startLiveDiagSession(meta: Omit<LiveDiagSessionMeta, 'sessionId' | 'startedAt'>): void {
  hydrateIfNeeded();
  const now = Date.now();
  sessionMeta = {
    sessionId: `ai_${now.toString(36)}`,
    startedAt: now,
    ...meta,
  };
  logLiveDiag('info', 'match', 'session_start', `${meta.mode}/${meta.matchLength} seats=[${meta.seats.join(',')}]`);
}

export function updateLiveDiagSession(patch: Partial<LiveDiagSessionMeta>): void {
  hydrateIfNeeded();
  if (!sessionMeta) return;
  sessionMeta = { ...sessionMeta, ...patch };
  schedulePersist(false);
}

export function logLiveDiag(
  lvl: LiveDiagLevel,
  cat: LiveDiagCategory,
  ev: string,
  msg?: unknown,
  st?: LiveDiagStateSnap,
): void {
  hydrateIfNeeded();
  const entry: LiveDiagEntry = {
    ts: Date.now(),
    lvl,
    cat,
    ev: String(ev || 'event').slice(0, 48),
  };
  const cleanMsg = sanitizeMsg(msg);
  if (cleanMsg) entry.msg = cleanMsg;
  if (st) {
    const compact: LiveDiagStateSnap = {};
    if (st.r) compact.r = st.r;
    if (st.p) compact.p = st.p;
    if (typeof st.a === 'number') compact.a = st.a;
    if (typeof st.h === 'number') compact.h = st.h;
    if (typeof st.evN === 'number') compact.evN = st.evN;
    if (typeof st.w === 'number') compact.w = st.w;
    if (typeof st.t === 'number') compact.t = st.t;
    if (Object.keys(compact).length > 0) entry.st = compact;
  }
  entries.push(entry);
  if (entries.length > MAX_MEMORY_ENTRIES) {
    entries.splice(0, entries.length - MAX_MEMORY_ENTRIES);
  }
  const urgent = lvl === 'error' || lvl === 'warn' || cat === 'match';
  schedulePersist(urgent);
}

export function getLiveDiagSummary(): {
  hasLogs: boolean;
  total: number;
  warnings: number;
  errors: number;
  lastTs: number;
  session: LiveDiagSessionMeta | null;
} {
  hydrateIfNeeded();
  let warnings = 0;
  let errors = 0;
  for (const e of entries) {
    if (e.lvl === 'warn') warnings++;
    else if (e.lvl === 'error') errors++;
  }
  return {
    hasLogs: entries.length > 0,
    total: entries.length,
    warnings,
    errors,
    lastTs: entries.length ? entries[entries.length - 1].ts : 0,
    session: sessionMeta ? { ...sessionMeta, seats: [...sessionMeta.seats] } : null,
  };
}

export function clearLiveDiagLog(): void {
  hydrated = true;
  sessionMeta = null;
  entries = [];
  if (persistTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

function formatStateShort(st?: LiveDiagStateSnap): string {
  if (!st) return '';
  const parts: string[] = [];
  if (st.r) parts.push(st.r);
  if (st.p) parts.push(st.p);
  if (typeof st.a === 'number') parts.push(`a=${st.a}`);
  if (typeof st.evN === 'number') parts.push(`n=${st.evN}`);
  if (typeof st.w === 'number') parts.push(`w=${st.w}`);
  if (typeof st.t === 'number') parts.push(`t=${st.t}`);
  return parts.length ? ` (${parts.join(' ')})` : '';
}

function formatRelTime(ts: number, baseTs: number): string {
  const diffSec = Math.max(0, (ts - baseTs) / 1000);
  if (diffSec < 100) return `+${diffSec.toFixed(1)}s`;
  return `+${Math.round(diffSec)}s`;
}

function formatEntryLine(e: LiveDiagEntry, baseTs: number): string {
  const tag = e.lvl === 'error' ? 'E' : e.lvl === 'warn' ? 'W' : 'I';
  const msgPart = e.msg ? ` ${e.msg}` : '';
  return `${formatRelTime(e.ts, baseTs)} ${tag}/${e.cat}:${e.ev}${formatStateShort(e.st)}${msgPart}`;
}

function buildHeaderLines(compact: boolean): string[] {
  const s = sessionMeta;
  const lines: string[] = [];
  if (s) {
    const base = [
      s.mode,
      s.matchLength,
      `h=${s.humanSeat}`,
      s.tilt3d ? '3D' : '2D',
      s.aiPace ? `pace=${s.aiPace}` : '',
      s.liveCoachMode ? `coach=${s.liveCoachMode}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(`session=${s.sessionId} ${base}`);
    if (s.seats.length) {
      lines.push(`seats=${s.seats.join(' | ')}${s.coach ? ` | coach:${s.coach}` : ''}`);
    }
    if (!compact && (s.platform || s.appVersion)) {
      lines.push(`env=${[s.platform, s.appVersion].filter(Boolean).join(' ')}`);
    }
  }
  return lines;
}

/**
 * Formats a compact diagnostic digest that strictly fits within `maxChars`.
 * Prioritizes session header, all recent errors/warnings, and the tail of recent events.
 */
export function formatLiveDiagLogCompact(maxChars: number): string {
  hydrateIfNeeded();
  if (!entries.length || maxChars < 40) return '';

  const baseTs = sessionMeta?.startedAt ?? entries[0].ts;
  const headerLines = buildHeaderLines(true);

  // Deduplicate/select important error & warning entries plus latest tail entries
  const selectedIdx = new Set<number>();
  const tailStart = Math.max(0, entries.length - 18);
  for (let i = tailStart; i < entries.length; i++) selectedIdx.add(i);
  for (let i = entries.length - 1; i >= 0 && selectedIdx.size < 32; i--) {
    if (entries[i].lvl === 'error' || entries[i].lvl === 'warn') {
      selectedIdx.add(i);
    }
  }
  const orderedIndices = Array.from(selectedIdx).sort((a, b) => a - b);
  const eventLines = orderedIndices.map((idx) => formatEntryLine(entries[idx], baseTs));

  const headerText = headerLines.join('\n');
  if (headerText.length >= maxChars) {
    return headerText.slice(0, maxChars);
  }

  // Fill from newest backwards so the freeze/crash tail is ALWAYS preserved
  const keptEvents: string[] = [];
  let used = headerText ? headerText.length + 1 : 0;
  for (let i = eventLines.length - 1; i >= 0; i--) {
    const line = eventLines[i];
    const addLen = line.length + (keptEvents.length > 0 ? 1 : 0);
    if (used + addLen > maxChars) {
      if (keptEvents.length === 0) {
        const room = maxChars - used;
        if (room > 16) keptEvents.push(`${line.slice(0, room - 1)}…`);
      }
      break;
    }
    keptEvents.push(line);
    used += addLen;
  }
  keptEvents.reverse();
  const out = headerText ? `${headerText}\n${keptEvents.join('\n')}` : keptEvents.join('\n');
  return out.slice(0, maxChars);
}

/**
 * Formats the full client diagnostic log for copy or `.txt` download.
 */
export function formatLiveDiagLogFull(): string {
  hydrateIfNeeded();
  if (!entries.length) return '';
  const baseTs = sessionMeta?.startedAt ?? entries[0].ts;
  const sum = getLiveDiagSummary();
  const head = [
    `=== paipu-review AI 대국 진단 로그 ===`,
    `generated=${new Date().toISOString()} total=${sum.total} warn=${sum.warnings} err=${sum.errors}`,
    ...buildHeaderLines(false),
    '--- events ---',
  ];
  const body = entries.map((e) => {
    const iso = new Date(e.ts).toISOString().slice(11, 23);
    const tag = e.lvl.toUpperCase().padEnd(5, ' ');
    const msgPart = e.msg ? ` | ${e.msg}` : '';
    return `[${iso} ${formatRelTime(e.ts, baseTs)}] ${tag} ${e.cat}:${e.ev}${formatStateShort(e.st)}${msgPart}`;
  });
  return [...head, ...body].join('\n');
}
