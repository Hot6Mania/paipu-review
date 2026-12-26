import { parseMjaiJsonlText, type ParsedPaipu } from './mjai.ts';

const API_URL_STORAGE_KEY = 'pr_convert_api_url';
const VISITOR_STORAGE_KEY = 'pr_convert_visitor';

export interface ConvertStatusUpdate {
  phase: 'submitting' | 'queued' | 'parsing';
  message: string;
  job?: string;
  position?: number;
}

export function getSavedConvertApiUrl(): string {
  try {
    const saved = localStorage.getItem(API_URL_STORAGE_KEY);
    if (saved && saved.trim()) return normalizeApiBase(saved);
  } catch {
    // ignore
  }
  const envUrl = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CONVERT_API_URL;
  return envUrl ? normalizeApiBase(envUrl) : '';
}

export function setSavedConvertApiUrl(url: string): string {
  const norm = url.trim() ? normalizeApiBase(url) : '';
  try {
    if (norm) localStorage.setItem(API_URL_STORAGE_KEY, norm);
    else localStorage.removeItem(API_URL_STORAGE_KEY);
  } catch {
    // ignore
  }
  return norm;
}

export function normalizeApiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new Error('변환 API 주소는 http:// 또는 https:// 로 시작해야 합니다.');
  }
  const u = new URL(trimmed);
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

const MAJSOUL_PAIPU_ID_RE =
  /(?:^|[\s:：=/?&])(\d{6}-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:_a?\d+)?(?:_\d+)?)(?=$|[\s"'<>),.;&])/;
const HOLO_UUID_RE =
  /(?:^|[\s:：=/?&#])([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:@[0-3])?)(?=$|[\s"'<>),.;&#?/.])/;
const RIICHI_CITY_ID_RE =
  /^(?:[a-zA-Z0-9]{20})(?:@[0-3])?$/;
const TENHOU_LOG_ID_RE =
  /(?:^|[\s:：=/?&])(\d{10}gm-[0-9a-fA-F]{4}-[0-9a-fA-F]{4,5}-[0-9a-fA-F]{8})(?=$|[\s"'<>),.;&])/;

export function isLikelyPaipuUrlOrId(raw: string): boolean {
  try {
    extractPaipuUrl(raw);
    return true;
  } catch {
    return false;
  }
}

export function extractPaipuUrl(raw: string): string {
  const text = raw.trim();
  if (!text) {
    throw new Error('패보 URL 또는 패보 ID를 입력해 주세요.');
  }

  // Bare Riichi City 20-char xid (e.g. dbuach902h9dub5gkd6g or dbuach902h9dub5gkd6g@3)
  if (RIICHI_CITY_ID_RE.test(text)) {
    return text;
  }

  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (match) {
    const candidate = match[0].replace(/[),.;]+$/, '');
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase();
    const isMajsoul =
      host.includes('mahjongsoul') || host.includes('maj-soul') || host.includes('majsoul');
    const isTenhou = host === 'tenhou.net' || host.endsWith('.tenhou.net');
    const isRiichiCity = host.includes('mahjong-jp.com') || host.includes('riichicity.com');
    const isHolo =
      host.includes('holo-jong.com') ||
      host.includes('holo-paipu') ||
      host.includes('holo-tracker') ||
      HOLO_UUID_RE.test(candidate);
    if (!isMajsoul && !isTenhou && !isRiichiCity && !isHolo) {
      throw new Error('작혼, 마작일번가, 홀로라이브 마작 또는 천봉 패보만 지원합니다.');
    }
    return candidate;
  }

  const msId = MAJSOUL_PAIPU_ID_RE.exec(text);
  if (msId) {
    return `https://game.mahjongsoul.com/?paipu=${msId[1]}`;
  }

  const holoId = HOLO_UUID_RE.exec(text);
  if (holoId) {
    return holoId[1].toLowerCase();
  }

  const thId = TENHOU_LOG_ID_RE.exec(text);
  if (thId) {
    return `https://tenhou.net/0/?log=${thId[1]}`;
  }

  throw new Error('유효한 패보 URL 또는 패보 ID를 찾을 수 없습니다.');
}

function getVisitorToken(): string {
  try {
    return localStorage.getItem(VISITOR_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function saveVisitorToken(token: string | null): void {
  if (!token) return;
  try {
    localStorage.setItem(VISITOR_STORAGE_KEY, token);
  } catch {
    // ignore
  }
}

export async function checkConvertApiHealth(
  apiBase: string,
): Promise<{ ok: boolean; version?: string; converterReady?: boolean; error?: string }> {
  const base = normalizeApiBase(apiBase);
  try {
    const resp = await fetch(`${base}/api/health`, {
      method: 'GET',
      cache: 'no-store',
    });
    const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (!resp.ok) {
      return { ok: false, error: String(data.error || `HTTP ${resp.status}`) };
    }
    return {
      ok: true,
      version: typeof data.version === 'string' ? data.version : undefined,
      converterReady: Boolean(data.converter_installed ?? data.url_fetch_available ?? true),
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof TypeError
          ? '서버에 연결할 수 없거나 CORS 허용 Origin 설정이 필요합니다.'
          : err instanceof Error
            ? err.message
            : String(err),
    };
  }
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function convertPaipuUrlViaApi(opts: {
  paipuUrl: string;
  apiBase: string;
  signal?: AbortSignal;
  onStatus?: (st: ConvertStatusUpdate) => void;
}): Promise<ParsedPaipu> {
  const base = normalizeApiBase(opts.apiBase);
  if (!base) {
    throw new Error('변환 API 주소를 먼저 설정해 주세요.');
  }
  const cleanUrl = extractPaipuUrl(opts.paipuUrl);

  opts.onStatus?.({
    phase: 'submitting',
    message: '변환 서버에 패보를 요청하는 중…',
  });

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const visitor = getVisitorToken();
  if (visitor) headers['X-Paipu-Visitor'] = visitor;

  const isTransientConvertError = (status: number, msg: string): boolean => {
    if (status >= 500 && status <= 599) return true;
    return /code\s*(540|151|104|500|502|503|504)|HTTP\s*5\d\d|\b540\b|timeout|timed out|closed|ECONNRESET/i.test(
      msg,
    );
  };

  const MAX_AUTO_RETRIES = 2;
  let resp!: Response;
  let data: Record<string, unknown> = {};

  for (let attempt = 0; attempt <= MAX_AUTO_RETRIES; attempt++) {
    try {
      resp = await fetch(`${base}/api/convert`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: cleanUrl }),
        signal: opts.signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (attempt < MAX_AUTO_RETRIES) {
        opts.onStatus?.({
          phase: 'submitting',
          message: `연결 재시도 중 (${attempt + 1}/${MAX_AUTO_RETRIES})…`,
        });
        await waitMs(750 * (attempt + 1), opts.signal);
        continue;
      }
      throw new Error('변환 서버에 연결할 수 없습니다. 주소와 CORS 허용 설정을 확인해 주세요.');
    }

    saveVisitorToken(resp.headers.get('X-Paipu-Visitor'));
    data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;

    if (resp.ok || resp.status === 202) {
      break;
    }

    const errMsg = String(data.error || `패보 변환 실패 · HTTP ${resp.status}`);
    if (attempt < MAX_AUTO_RETRIES && isTransientConvertError(resp.status, errMsg)) {
      opts.onStatus?.({
        phase: 'submitting',
        message: `일시적 오류 발생 · 자동 재시도 중 (${attempt + 1}/${MAX_AUTO_RETRIES})…`,
      });
      await waitMs(750 * (attempt + 1), opts.signal);
      continue;
    }
    throw new Error(errMsg);
  }

  // Handle paipu-select async queue (202 Accepted -> poll /api/convert/status?job=...)
  const deadline = Date.now() + 10 * 60 * 1000;
  let pollErrors = 0;

  while (typeof data.job === 'string' && data.job.length > 0) {
    const job = data.job;
    const pos = typeof data.position === 'number' ? data.position : undefined;
    const pollSec = Math.min(5, Math.max(2, Number(data.poll_after) || 2));
    opts.onStatus?.({
      phase: 'queued',
      job,
      position: pos,
      message: pos ? `변환 대기열 처리 중 · 순번 ${pos}` : '변환 대기열 처리 중…',
    });

    if (Date.now() > deadline) {
      throw new Error('변환 대기 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.');
    }

    await waitMs(pollSec * 1000, opts.signal);

    const pollHeaders: Record<string, string> = {};
    const curVisitor = getVisitorToken();
    if (curVisitor) pollHeaders['X-Paipu-Visitor'] = curVisitor;

    try {
      const pollResp = await fetch(
        `${base}/api/convert/status?job=${encodeURIComponent(job)}`,
        {
          method: 'GET',
          headers: pollHeaders,
          cache: 'no-store',
          signal: opts.signal,
        },
      );
      saveVisitorToken(pollResp.headers.get('X-Paipu-Visitor'));
      data = (await pollResp.json().catch(() => ({}))) as Record<string, unknown>;
      pollErrors = 0;

      if (!pollResp.ok && pollResp.status !== 202) {
        throw new Error(String(data.error || `변환 상태 조회 실패 · HTTP ${pollResp.status}`));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      if (err instanceof TypeError && ++pollErrors <= 2) {
        continue;
      }
      throw err;
    }
  }

  opts.onStatus?.({
    phase: 'parsing',
    message: '변환된 패보를 불러오는 중…',
  });

  if (!Array.isArray(data.log)) {
    throw new Error(String(data.error || '변환 결과에 패보 데이터가 없습니다.'));
  }

  const ref = typeof data.ref === 'string' && data.ref ? data.ref : 'converted_paipu';
  const rawJsonStr = JSON.stringify(data);
  const parsed = parseMjaiJsonlText(rawJsonStr, `${ref}.json`);
  parsed.paipu_url = cleanUrl;
  parsed.raw_json = rawJsonStr;

  // Infer preferred seat from converter metadata (`view_seat`), `@seat` suffix, or Tenhou URL `tw=`
  const pnum = parsed.seats.length;
  if (typeof data.view_seat === 'number' && data.view_seat >= 0 && data.view_seat < pnum) {
    parsed.preferred_seat = data.view_seat;
  } else {
    const atMatch = /@([0-3])(?:$|[/?#&\s])/.exec(cleanUrl);
    if (atMatch) {
      const s = Number(atMatch[1]);
      if (s >= 0 && s < pnum) parsed.preferred_seat = s;
    } else {
      try {
        const u = new URL(cleanUrl);
        const tw = u.searchParams.get('tw');
        if (tw !== null && /^\d+$/.test(tw)) {
          const s = Number(tw);
          if (s >= 0 && s < pnum) parsed.preferred_seat = s;
        }
      } catch {
        // ignore
      }
    }
  }
  return parsed;
}
