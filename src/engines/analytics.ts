/**
 * Library Statistics & holo-tracker-style AI Analytics Engine.
 *
 * Powers:
 *  - Review Library filtering (model, period: all/month/date-range, 4P/3P separate,
 *    platform, game length, search, sort, per-game stats include/exclude, CSV export)
 *  - Separate 4P / 3P aggregate stats, per-model comparison table, weakness counts,
 *    and 4P / 3P separate play-style statistics (deduplicated by paipu_id)
 *  - holo-tracker-style AI Analytics page (KPIs, rating trend, placement breakdown,
 *    riichi/call tendencies, rating histogram, sortable category/stage/situation
 *    accuracy breakdown, divergences/risky discards, and 2-model comparison)
 */

import { getMiaiScoringProfile } from './miaiReport.ts';
import {
  computeGradeIndex,
  effectiveDecisionSeverity,
  gradeCutoffsFor,
  gradeFromCutoffs,
  isPxrModel,
} from './summary.ts';
import type {
  EngineKind,
  GameMode,
  MetricType,
  ReviewDecision,
  ReviewResultV1,
  SeatSummaryStats,
  SeverityLevel,
} from './types.ts';
import type { StoredReviewRecord } from '../storage/reviewLibrary.ts';
import { detectPaipuPlatformAndRoom } from '../storage/roomReviewPrefs.ts';
import { matchesUserNickname } from '../storage/userProfile.ts';

export type PlatformId = 'majsoul' | 'tenhou' | 'riichicity' | 'holojong' | 'local';
export type RoundLengthFilter = 'all' | 'east' | 'hanchan';
export type NativeLossKind = 'miai_pt' | 'prism_ev' | 'pxr_nll';
export type LibrarySortKey =
  | 'recent'
  | 'game_recent'
  | 'rating_desc'
  | 'rating_asc'
  | 'match_desc'
  | 'match_asc'
  | 'rank_asc'
  | 'rank_desc';

export const PLATFORM_LABELS: Record<PlatformId, string> = {
  majsoul: '작혼',
  tenhou: '천봉',
  riichicity: '마작일번가',
  holojong: '홀로라이브 마작',
  local: '로컬 파일',
};

const PLATFORM_ORDER: PlatformId[] = ['majsoul', 'tenhou', 'riichicity', 'holojong', 'local'];

const RATING_ALPHA = 350.0;
const UTILITY_SPAN: Record<GameMode, number> = { '4p': 5.0 / 3.0, '3p': 2.0 };
const HOLO2_NORM_SCALE = 0.00063;
const MATCH_LOSS_EPS = 1e-6;

export interface PlayStyleCounts {
  games: number;
  rounds: number;
  agariCount: number;
  dealInCount: number;
  riichiCount: number;
  callCount: number;
  agariPointsSum: number;
  agariTurnSum: number;
  ryukyokuCount: number;
  ryukyokuTenpaiCount: number;
  riichiFirstCount: number;
  riichiChaseCount: number;
  riichiChasedCount: number;
  riichiAgariCount: number;
  riichiDealInCount: number;
  dealInWhileRiichi: number;
  dealInWhileCall: number;
}

export interface PlayStyleSummary extends PlayStyleCounts {
  agariRate: number | null;
  dealInRate: number | null;
  riichiRate: number | null;
  callRate: number | null;
  avgAgariPoints: number | null;
  avgAgariTurn: number | null;
  ryukyokuTenpaiRate: number | null;
  riichiFirstRate: number | null;
  riichiChaseRate: number | null;
  riichiChasedRate: number | null;
  riichiAgariRate: number | null;
  riichiDealInRate: number | null;
  dealInRiichiRate: number | null;
  dealInCallRate: number | null;
}

export interface EnrichedReviewRow {
  record: StoredReviewRecord;
  id: string;
  paipuId: string;
  sourceName: string;
  paipuUrl?: string;
  platform: PlatformId;
  roomLabel: string;
  isAiPlay: boolean;
  mode: GameMode;
  roundLength: 'single' | 'east' | 'hanchan' | 'unknown';
  engine: EngineKind;
  metricType: MetricType;
  modelVersion: string;
  dateMs: number;
  reviewedAtMs: number;
  gameDateLabel: string;
  gameTimeCompact: string;
  monthKey: string; // YYYY-MM
  dateKey: string; // YYYY-MM-DD
  seat: number;
  seatName: string;
  seatDan?: string;
  seatWindLabel: string;
  opponents: { name: string; dan?: string; score: number }[];
  finalScores: number[];
  seatScore: number;
  placement: number; // 1..pnum
  decisions: number;
  exactMatches: number;
  top2Matches: number;
  top3Matches: number;
  badMoves: number;
  majorBlunders: number;
  criticalBlunders: number;
  rating: number | null;
  grade: string | null;
  matchRate: number | null;
  badRate: number | null;
  majorRate: number | null;
  criticalRate: number | null;
  avgEvLoss: number | null;
  avgNormLoss: number | null;
  avgNativeLoss: number | null;
  maxNormLoss: number;
  maxNativeLoss: number;
  evLossSum: number;
  normLossSum: number;
  nativeLossSum: number;
  nativeLossKind: NativeLossKind;
  ratingScoreSum: number;
  discardBlunders: number;
  riichiBlunders: number;
  callBlunders: number;
  playStyle: PlayStyleCounts;
  excluded: boolean;
}

export interface LibraryFilterState {
  mode: 'all' | '4p' | '3p';
  modelVersion: string; // 'all' or specific model_version
  platform: 'all' | PlatformId;
  month: string; // '' or 'YYYY-MM'
  dateFrom: string; // '' or 'YYYY-MM-DD'
  dateTo: string; // '' or 'YYYY-MM-DD'
  roundLength: RoundLengthFilter;
  onlyMine: boolean;
  query: string;
  sort: LibrarySortKey;
}

export interface AggregateMetrics {
  games: number;
  decisions: number;
  avgRating: number | null;
  overallGrade: string | null;
  avgPlacement: number | null;
  matchRate: number | null;
  top2Rate: number | null;
  top3Rate: number | null;
  badRate: number | null;
  majorRate: number | null;
  criticalRate: number | null;
  blundersPerGame: number | null;
  avgNormLoss: number | null;
  avgEvLoss: number | null;
  avgNativeLoss: number | null;
  nativeLossPerGame: number | null;
}

export interface ModelStatsRow extends AggregateMetrics {
  modelVersion: string;
  mode: GameMode;
  metricType: MetricType;
}

export interface WeaknessRow {
  modelVersion: string;
  mode: GameMode;
  games: number;
  discard: number;
  riichi: number;
  call: number;
}

export interface LibraryDashboard {
  filteredRows: EnrichedReviewRow[];
  includedCount: number;
  excludedCount: number;
  byMode: Record<GameMode, AggregateMetrics>;
  byModel: ModelStatsRow[];
  weaknessByModel: WeaknessRow[];
  playStyleByMode: Record<GameMode, PlayStyleSummary>;
  availableMonths: { month: string; count: number }[];
  availableModels: { modelVersion: string; mode: GameMode; count: number }[];
  platformCounts: Record<PlatformId, number>;
  modeCounts: Record<GameMode, number>;
  lengthCounts: Record<'single' | 'east' | 'hanchan' | 'unknown', number>;
}

export interface BreakdownBucketStats {
  key: string;
  decisions: number;
  rating: number | null;
  matchRate: number | null;
  minorRate: number | null;
  badRate: number | null;
  majorRate: number | null;
  avgNormLoss: number | null;
  avgEvLoss: number | null;
  avgNativeLoss: number | null;
}

export interface AnalyticsTrendPoint {
  reviewId: string;
  paipuId: string;
  seat: number;
  dateMs: number;
  sourceName: string;
  platform: PlatformId;
  rating: number;
  grade: string | null;
  rank: number;
  matchRate: number | null;
  badRate: number | null;
}

export interface AnalyticsDivergenceItem {
  reviewId: string;
  paipuId: string;
  sourceName: string;
  platform: PlatformId;
  mode: GameMode;
  modelVersion: string;
  metricType: MetricType;
  seat: number;
  seatName: string;
  roundIdx: number;
  roundNo: number;
  honba: number;
  stepIdx: number;
  turn: number;
  category: string;
  actual: string;
  best: string;
  severity: SeverityLevel;
  evLoss: number;
  normLoss: number;
  nativeLoss: number;
  nativeLossKind: NativeLossKind;
  prob: number;
  bestProb: number;
  ledToDealIn: boolean;
  facingRiichi: boolean;
  isAllLast: boolean;
  actualDealIn: number | null;
  bestDealIn: number | null;
  dateMs: number;
}

export interface AnalyticsStyleMetrics {
  riichiOpps: number;
  riichiActualRate: number | null;
  riichiAiRate: number | null;
  overRiichis: number;
  underRiichis: number;
  riichiTendency: 'aggressive' | 'passive' | 'balanced';
  callOpps: number;
  callActualRate: number | null;
  callAiRate: number | null;
  overCalls: number;
  underCalls: number;
  callTendency: 'aggressive' | 'passive' | 'balanced';
  dealInBlunders: number;
  dealInBlunderRate: number | null;
  dealInBlunderItems: Array<{
    reviewId: string;
    seat: number;
    roundIdx: number;
    roundNo: number;
    honba: number;
    stepIdx: number;
    turn: number;
    dateMs: number;
  }>;
  bestGame: AnalyticsTrendPoint | null;
  worstGame: AnalyticsTrendPoint | null;
}

export interface ModelComparisonResult {
  modelA: string;
  modelB: string;
  nativeLossKindA: NativeLossKind;
  nativeLossKindB: NativeLossKind;
  sharedCount: number;
  countA: number;
  countB: number;
  statsA: AggregateMetrics;
  statsB: AggregateMetrics;
  ratingDiff: number | null;
  matchDiff: number | null;
  badDiff: number | null;
  correlation: number | null;
  sharedGames: {
    paipuId: string;
    dateMs: number;
    sourceName: string;
    platform: PlatformId;
    rank: number;
    seat: number;
    reviewIdA: string;
    reviewIdB: string;
    ratingA: number;
    ratingB: number;
    gradeA: string | null;
    gradeB: string | null;
    matchA: number | null;
    matchB: number | null;
    badA: number | null;
    badB: number | null;
  }[];
}

export interface AiAnalyticsResult {
  mode: GameMode;
  modelVersion: string;
  engine: EngineKind;
  metricType: MetricType;
  nativeLossKind: NativeLossKind;
  availableModels: { modelVersion: string; count: number; avgRating: number | null }[];
  kpi: AggregateMetrics & {
    worstMoveLoss: number;
    worstNativeLoss: number;
    dealInBlunders: number;
    dealInBlunderRate: number | null;
  };
  trend: AnalyticsTrendPoint[];
  byRank: Record<number, AggregateMetrics>;
  style: AnalyticsStyleMetrics;
  histogram: Record<string, number>;
  breakdown: {
    byCategory: Record<string, BreakdownBucketStats>;
    byStage: Record<'early' | 'mid' | 'late', BreakdownBucketStats>;
    bySituation: Record<'facing_riichi' | 'oya' | 'ko' | 'all_last', BreakdownBucketStats>;
  };
  topBlunders: AnalyticsDivergenceItem[];
  riskyDiscards: AnalyticsDivergenceItem[];
  playStyle: PlayStyleSummary;
  comparison: ModelComparisonResult | null;
  rows: EnrichedReviewRow[];
}

// ---------------------------------------------------------------------------
// Helpers: Platform, Date, Seat Resolution, Final Scores, Play Style
// ---------------------------------------------------------------------------

const MAJSOUL_REF_RE = /\b(\d{2})(\d{2})(\d{2})-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
const TENHOU_REF_RE = /\b(20\d{2})(\d{2})(\d{2})(\d{2})gm-[0-9a-fA-F]{4}-[0-9a-fA-F]{4,5}-[0-9a-fA-F]{8}/;
const HOLO_UUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/;
const RIICHI_CITY_ID_RE = /^[a-zA-Z0-9]{20}(?:@[0-3])?(?:\.json|\.jsonl)?$/;

export function detectPlatform(rec: {
  paipu_url?: string;
  source_name?: string;
  paipu_id?: string;
  payload?: ReviewResultV1;
}): PlatformId {
  const url = String(rec.paipu_url || rec.payload?.paipu_url || '').trim();
  const src = String(rec.source_name || rec.payload?.source_name || '').trim();
  const pid = String(rec.paipu_id || rec.payload?.paipu_id || '').trim();
  const combined = `${url} ${src} ${pid}`;

  if (/mahjongsoul|maj-soul/i.test(url) || MAJSOUL_REF_RE.test(combined)) {
    return 'majsoul';
  }
  if (/tenhou\.net/i.test(url) || TENHOU_REF_RE.test(combined)) {
    return 'tenhou';
  }
  if (
    /mahjong-jp|riichicity|riichi-city|janryumon/i.test(url) ||
    RIICHI_CITY_ID_RE.test(src) ||
    RIICHI_CITY_ID_RE.test(url)
  ) {
    return 'riichicity';
  }
  if (/holo/i.test(url) || (HOLO_UUID_RE.test(combined) && !MAJSOUL_REF_RE.test(combined))) {
    return 'holojong';
  }
  return 'local';
}

export function extractReviewDateMs(rec: StoredReviewRecord): number {
  const payloadGameMs = Number(rec.payload?.game_time_ms || 0);
  if (Number.isFinite(payloadGameMs) && payloadGameMs > 946684800000) {
    return payloadGameMs;
  }
  const combined = `${rec.paipu_url || ''} ${rec.source_name || ''} ${rec.paipu_id || ''}`;
  const th = TENHOU_REF_RE.exec(combined);
  if (th) {
    const dt = new Date(Number(th[1]), Number(th[2]) - 1, Number(th[3]), Number(th[4]), 0, 0);
    if (!Number.isNaN(dt.getTime())) return dt.getTime();
  }
  const ms = MAJSOUL_REF_RE.exec(combined);
  if (ms) {
    const yr = 2000 + Number(ms[1]);
    const mo = Number(ms[2]);
    const dy = Number(ms[3]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      // Preserve time-of-day from created_at if same calendar day, otherwise noon local
      const created = new Date(rec.created_at || Date.now());
      if (
        created.getFullYear() === yr &&
        created.getMonth() + 1 === mo &&
        created.getDate() === dy
      ) {
        return created.getTime();
      }
      const dt = new Date(yr, mo - 1, dy, 12, 0, 0);
      if (!Number.isNaN(dt.getTime())) return dt.getTime();
    }
  }
  if (rec.created_at && Number.isFinite(rec.created_at)) return rec.created_at;
  if (rec.payload?.start_at && rec.payload.start_at > 1e9) return rec.payload.start_at * 1000;
  return Date.now();
}

export function extractGameDateLabel(rec: StoredReviewRecord, fallbackMs: number): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const fmtFull = (msVal: number) => {
    const d = new Date(msVal);
    return `${d.getFullYear()}.${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const payloadGameMs = Number(rec.payload?.game_time_ms || 0);
  if (Number.isFinite(payloadGameMs) && payloadGameMs > 946684800000) {
    return fmtFull(payloadGameMs);
  }
  const combined = `${rec.paipu_url || ''} ${rec.source_name || ''} ${rec.paipu_id || ''}`;
  const th = TENHOU_REF_RE.exec(combined);
  if (th) {
    return `${th[1]}.${th[2]}.${th[3]} ${th[4]}:00`;
  }
  const ms = MAJSOUL_REF_RE.exec(combined);
  if (ms) {
    const yr = 2000 + Number(ms[1]);
    const mo = Number(ms[2]);
    const dy = Number(ms[3]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      return `${yr}.${pad2(mo)}.${pad2(dy)}`;
    }
  }
  return fmtFull(fallbackMs);
}

function extractGameTimeCompact(rec: StoredReviewRecord, dateMs: number): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const fmtHm = (msVal: number) => {
    const d = new Date(msVal);
    return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };
  const payloadGameMs = Number(rec.payload?.game_time_ms || 0);
  if (Number.isFinite(payloadGameMs) && payloadGameMs > 946684800000) {
    return fmtHm(payloadGameMs);
  }
  const combined = `${rec.paipu_url || ''} ${rec.source_name || ''} ${rec.paipu_id || ''}`;
  const th = TENHOU_REF_RE.exec(combined);
  if (th) {
    return `${th[2]}/${th[3]} ${th[4]}:00`;
  }
  const ms = MAJSOUL_REF_RE.exec(combined);
  if (ms) {
    const yr = 2000 + Number(ms[1]);
    const mo = Number(ms[2]);
    const dy = Number(ms[3]);
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
      return `${pad2(mo)}/${pad2(dy)}`;
    }
  }
  return fmtHm(dateMs);
}

function formatDateParts(ms: number): { monthKey: string; dateKey: string } {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return { monthKey: `${y}-${m}`, dateKey: `${y}-${m}-${day}` };
}

function finalScoresFromPayload(payload: ReviewResultV1): number[] {
  const pnum = payload.mode === '3p' ? 3 : 4;
  const startPoints = pnum === 3 ? 35000 : 25000;
  const scores = new Array<number>(pnum).fill(startPoints);
  if (!payload.rounds?.length) return scores;
  const last = payload.rounds[payload.rounds.length - 1];
  for (let s = 0; s < pnum; s++) {
    scores[s] = Number(last.scores?.[s] ?? startPoints);
  }
  for (const ev of last.events || []) {
    if (ev.type === 'reach_accepted') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < pnum) scores[a] -= 1000;
    } else if ((ev.type === 'hora' || ev.type === 'ryukyoku') && Array.isArray(ev.deltas)) {
      for (let s = 0; s < pnum; s++) {
        scores[s] += Number(ev.deltas[s] || 0);
      }
    }
  }
  return scores;
}

function resolveTargetSeat(rec: StoredReviewRecord, userNicknames: string[]): number {
  const payload = rec.payload;
  const seats = payload?.seats || [];
  const summaries = payload?.seat_summaries || {};
  const hasDecs = (s: number) => (summaries[s]?.decisions ?? 0) > 0;
  const platform = detectPlatform(rec);

  if (userNicknames.length > 0) {
    const nickIdx = seats.findIndex(
      (s, i) => matchesUserNickname(s.nickname, userNicknames, platform) && hasDecs(i),
    );
    if (nickIdx >= 0) return nickIdx;
    const anyNick = seats.findIndex((s) => matchesUserNickname(s.nickname, userNicknames, platform));
    if (anyNick >= 0) return anyNick;
  }

  const fs = rec.focus_seat ?? 0;
  if (fs >= 0 && fs < seats.length && hasDecs(fs)) return fs;
  for (let i = 0; i < seats.length; i++) {
    if (hasDecs(i)) return i;
  }
  return Math.max(0, Math.min(seats.length - 1, fs));
}

function emptyPlayStyleCounts(): PlayStyleCounts {
  return {
    games: 0,
    rounds: 0,
    agariCount: 0,
    dealInCount: 0,
    riichiCount: 0,
    callCount: 0,
    agariPointsSum: 0,
    agariTurnSum: 0,
    ryukyokuCount: 0,
    ryukyokuTenpaiCount: 0,
    riichiFirstCount: 0,
    riichiChaseCount: 0,
    riichiChasedCount: 0,
    riichiAgariCount: 0,
    riichiDealInCount: 0,
    dealInWhileRiichi: 0,
    dealInWhileCall: 0,
  };
}

export function extractPlayStyleFromPayload(payload: ReviewResultV1, seat: number): PlayStyleCounts {
  const ps = emptyPlayStyleCounts();
  ps.games = 1;
  for (const rnd of payload.rounds || []) {
    ps.rounds += 1;
    let seatTurns = 0;
    let myRiichi = false;
    let oppRiichi = false;
    let myRiichiWasFirst = false;
    let oppRiichiAfterMe = false;
    let myCalled = false;
    let myAgari = false;
    let myDealIn = false;

    for (const ev of rnd.events || []) {
      const actor = Number(ev.actor ?? -1);
      if (ev.type === 'tsumo' && actor === seat) {
        seatTurns += 1;
      } else if (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') {
        if (actor === seat) myCalled = true;
      } else if (ev.type === 'reach_accepted') {
        if (actor === seat) {
          if (!myRiichi) {
            myRiichi = true;
            myRiichiWasFirst = !oppRiichi;
          }
        } else if (actor >= 0) {
          oppRiichi = true;
          if (myRiichi) oppRiichiAfterMe = true;
        }
      } else if (ev.type === 'hora') {
        const target = Number(ev.target ?? actor);
        const deltas = Array.isArray(ev.deltas) ? ev.deltas : [];
        if (actor === seat) {
          myAgari = true;
          ps.agariCount += 1;
          const pts = Math.max(0, Number(deltas[seat] || 0));
          ps.agariPointsSum += pts;
          ps.agariTurnSum += Math.max(1, seatTurns);
        } else if (target === seat && target !== actor) {
          myDealIn = true;
          ps.dealInCount += 1;
          if (myRiichi) ps.dealInWhileRiichi += 1;
          if (myCalled) ps.dealInWhileCall += 1;
        }
      } else if (ev.type === 'ryukyoku') {
        ps.ryukyokuCount += 1;
        const deltas = Array.isArray(ev.deltas) ? ev.deltas : [];
        if (Number(deltas[seat] || 0) > 0) {
          ps.ryukyokuTenpaiCount += 1;
        }
      }
    }

    if (myRiichi) {
      ps.riichiCount += 1;
      if (myRiichiWasFirst) ps.riichiFirstCount += 1;
      else ps.riichiChaseCount += 1;
      if (oppRiichiAfterMe) ps.riichiChasedCount += 1;
      if (myAgari) ps.riichiAgariCount += 1;
      if (myDealIn) ps.riichiDealInCount += 1;
    }
    if (myCalled) {
      ps.callCount += 1;
    }
  }
  return ps;
}

function finalizePlayStyle(c: PlayStyleCounts): PlayStyleSummary {
  const pct = (a: number, b: number) => (b > 0 ? Number(((a * 100) / b).toFixed(1)) : null);
  return {
    ...c,
    agariRate: pct(c.agariCount, c.rounds),
    dealInRate: pct(c.dealInCount, c.rounds),
    riichiRate: pct(c.riichiCount, c.rounds),
    callRate: pct(c.callCount, c.rounds),
    avgAgariPoints: c.agariCount > 0 ? Math.round(c.agariPointsSum / c.agariCount) : null,
    avgAgariTurn: c.agariCount > 0 ? Number((c.agariTurnSum / c.agariCount).toFixed(2)) : null,
    ryukyokuTenpaiRate: pct(c.ryukyokuTenpaiCount, c.ryukyokuCount),
    riichiFirstRate: pct(c.riichiFirstCount, c.riichiCount),
    riichiChaseRate: pct(c.riichiChaseCount, c.riichiCount),
    riichiChasedRate: pct(c.riichiChasedCount, c.riichiCount),
    riichiAgariRate: pct(c.riichiAgariCount, c.riichiCount),
    riichiDealInRate: pct(c.riichiDealInCount, c.riichiCount),
    dealInRiichiRate: pct(c.dealInWhileRiichi, c.dealInCount),
    dealInCallRate: pct(c.dealInWhileCall, c.dealInCount),
  };
}

function addPlayStyle(dst: PlayStyleCounts, src: PlayStyleCounts): void {
  dst.games += src.games;
  dst.rounds += src.rounds;
  dst.agariCount += src.agariCount;
  dst.dealInCount += src.dealInCount;
  dst.riichiCount += src.riichiCount;
  dst.callCount += src.callCount;
  dst.agariPointsSum += src.agariPointsSum;
  dst.agariTurnSum += src.agariTurnSum;
  dst.ryukyokuCount += src.ryukyokuCount;
  dst.ryukyokuTenpaiCount += src.ryukyokuTenpaiCount;
  dst.riichiFirstCount += src.riichiFirstCount;
  dst.riichiChaseCount += src.riichiChaseCount;
  dst.riichiChasedCount += src.riichiChasedCount;
  dst.riichiAgariCount += src.riichiAgariCount;
  dst.riichiDealInCount += src.riichiDealInCount;
  dst.dealInWhileRiichi += src.dealInWhileRiichi;
  dst.dealInWhileCall += src.dealInWhileCall;
}

function isBadSeverity(sev?: SeverityLevel): boolean {
  return sev === 'bad' || sev === 'major' || sev === 'critical';
}

function isCallActionStr(act: string): boolean {
  const s = String(act || '').toLowerCase();
  return (
    s === 'skip' ||
    s === 'pass' ||
    s.startsWith('chi') ||
    s.startsWith('pon') ||
    s.startsWith('kan') ||
    s.startsWith('ankan') ||
    s.startsWith('kakan') ||
    s.startsWith('daiminkan')
  );
}

function isRiichiActionStr(act: string): boolean {
  const s = String(act || '').toLowerCase();
  return s === 'riichi' || s.startsWith('riichi:');
}

function decisionProbRatio(dec: ReviewDecision): number {
  if (dec.severity === 'match' || dec.actual_rank === 1) return 1.0;
  const bestP = dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0;
  if (bestP <= 1e-9) return dec.prob > 0 ? 1.0 : 0.0;
  return Math.max(0, Math.min(1, Math.max(0, dec.prob) / bestP));
}

export function nativeLossKindFor(
  engine: EngineKind,
  modelVersion: string,
  metricType: MetricType,
): NativeLossKind {
  const low = String(modelVersion || '').toLowerCase();
  if (engine === 'miai' || low.startsWith('miai')) return 'miai_pt';
  if (engine === 'pxr' || engine === 'custom' || low.startsWith('pxr') || low.startsWith('custom-')) return 'pxr_nll';
  if (metricType === 'ev' || engine === 'prism') return 'prism_ev';
  return 'pxr_nll';
}

function miaiBotFromModelVersion(modelVersion: string): string {
  const m = String(modelVersion || '').toLowerCase().match(/miai-(?:3p-)?([abch])/);
  return m ? m[1].toUpperCase() : 'B';
}

export function decisionNativeLoss(
  dec: ReviewDecision,
  mode: GameMode,
  engine: EngineKind,
  modelVersion: string,
  metricType: MetricType,
): number {
  const kind = nativeLossKindFor(engine, modelVersion, metricType);
  if (kind === 'miai_pt') {
    if (typeof dec.pt_loss === 'number' && Number.isFinite(dec.pt_loss)) {
      return Math.max(0, dec.pt_loss);
    }
    if (dec.actual_rank === 1) return 0;
    const cands = dec.candidates || [];
    const matchedCand =
      cands.find(
        (c) =>
          c.action === dec.actual &&
          (dec.actual_tsumogiri === undefined ||
            c.tsumogiri === undefined ||
            c.tsumogiri === dec.actual_tsumogiri),
      ) || cands.find((c) => c.action === dec.actual);
    if (matchedCand && typeof matchedCand.pt_loss === 'number' && Number.isFinite(matchedCand.pt_loss)) {
      return Math.max(0, matchedCand.pt_loss);
    }
    if (typeof dec.temperature === 'number' && Number.isFinite(dec.temperature)) {
      const gap =
        typeof dec.logit_gap === 'number' && Number.isFinite(dec.logit_gap)
          ? Math.max(0, dec.logit_gap)
          : Math.max(0, Number(dec.ev_loss || 0));
      const profile = getMiaiScoringProfile(mode === '3p' ? 3 : 4, miaiBotFromModelVersion(modelVersion));
      return Math.max(0, dec.temperature * gap * profile.ptPerUnit);
    }
    return 0;
  }
  if (kind === 'pxr_nll' && typeof dec.logit_gap === 'number' && Number.isFinite(dec.logit_gap)) {
    return dec.actual_rank === 1 ? 0 : Math.max(0, dec.logit_gap);
  }
  return dec.actual_rank === 1 ? 0 : Math.max(0, Number(dec.ev_loss || 0));
}

function decisionNormLoss(dec: ReviewDecision, mode: GameMode, metricType: MetricType): number {
  if (typeof dec.norm_loss === 'number' && Number.isFinite(dec.norm_loss)) {
    return Math.max(0, dec.norm_loss);
  }
  const ev = Math.max(0, Number(dec.ev_loss || 0));
  if (metricType === 'prob') return ev * HOLO2_NORM_SCALE;
  return ev / (UTILITY_SPAN[mode] ?? UTILITY_SPAN['4p']);
}

const SEAT_WINDS_4P = ['동가', '남가', '서가', '북가'];
const SEAT_WINDS_3P = ['동가', '남가', '서가'];

export function buildEnrichedReviewRows(
  records: StoredReviewRecord[],
  userNicknames: string[],
  excludedIds: Set<string>,
): EnrichedReviewRow[] {
  return records.map((rec) => {
    const payload = rec.payload;
    const mode: GameMode = rec.mode === '3p' ? '3p' : '4p';
    const metricType: MetricType =
      payload?.metric_type === 'prob' || rec.engine === 'miai' || rec.engine === 'pxr' || rec.engine === 'custom' ? 'prob' : 'ev';
    const seat = resolveTargetSeat(rec, userNicknames);
    const seats = payload?.seats || [];
    const seatMeta = seats[seat];
    const seatName = seatMeta?.nickname || rec.seat_names?.[seat] || `Player ${seat + 1}`;
    const finalScores = finalScoresFromPayload(payload);
    const ranked = finalScores
      .map((sc, s) => ({ s, sc }))
      .sort((a, b) => b.sc - a.sc || a.s - b.s);
    const placement = Math.max(1, ranked.findIndex((r) => r.s === seat) + 1);
    const seatScore = finalScores[seat] ?? (mode === '3p' ? 35000 : 25000);
    const opponents = seats
      .map((s, idx) => ({
        idx,
        name: s.nickname || `Player ${idx + 1}`,
        dan: s.dan,
        score: finalScores[idx] ?? (mode === '3p' ? 35000 : 25000),
      }))
      .filter((s) => s.idx !== seat)
      .sort((a, b) => b.score - a.score || a.idx - b.idx)
      .map(({ name, dan, score }) => ({ name, dan, score }));

    const sum: SeatSummaryStats | undefined = payload?.seat_summaries?.[seat];

    let decisions = 0;
    let exactMatches = 0;
    let top2Matches = 0;
    let top3Matches = 0;
    let badMoves = 0;
    let majorBlunders = 0;
    let criticalBlunders = 0;
    let evLossSum = 0;
    let normLossSum = 0;
    let nativeLossSum = 0;
    let maxNormLoss = 0;
    let maxNativeLoss = 0;
    let ratingScoreSum = 0;
    const nativeLossKind = nativeLossKindFor(rec.engine, rec.model_version, metricType);
    let discardBlunders = 0;
    let riichiBlunders = 0;
    let callBlunders = 0;

    const isPxr = isPxrModel(rec.engine, rec.model_version);
    for (const rnd of payload?.rounds || []) {
      for (const dec of rnd.decisions || []) {
        if (Number(dec.seat ?? -1) !== seat) continue;
        const sev = effectiveDecisionSeverity(dec, mode, metricType, rec.engine, rec.model_version);
        const ev = Math.max(0, Number(dec.ev_loss || 0));
        const nl = decisionNormLoss(dec, mode, metricType);
        const natL = decisionNativeLoss(dec, mode, rec.engine, rec.model_version, metricType);
        const isMatch = sev === 'match' || dec.actual_rank === 1 || ev <= MATCH_LOSS_EPS;
        decisions += 1;
        if (isMatch) exactMatches += 1;
        if (dec.actual_rank <= 2 || isMatch) top2Matches += 1;
        if (dec.actual_rank <= 3 || isMatch) top3Matches += 1;
        if (isBadSeverity(sev)) {
          badMoves += 1;
          const isRiichi =
            dec.category === 'riichi' ||
            isRiichiActionStr(dec.actual) ||
            isRiichiActionStr(dec.best);
          const isCall =
            dec.category === 'call' ||
            Boolean(dec.trigger_pai) ||
            isCallActionStr(dec.actual) ||
            isCallActionStr(dec.best);
          if (isRiichi) riichiBlunders += 1;
          else if (isCall) callBlunders += 1;
          else discardBlunders += 1;
        }
        if (sev === 'major' || sev === 'critical') majorBlunders += 1;
        if (sev === 'critical') criticalBlunders += 1;
        evLossSum += ev;
        normLossSum += nl;
        nativeLossSum += natL;
        if (nl > maxNormLoss) maxNormLoss = nl;
        if (natL > maxNativeLoss) maxNativeLoss = natL;
        if (metricType === 'prob') {
          ratingScoreSum += decisionProbRatio(dec);
        }
      }
    }

    const pct = (v: number) => (decisions > 0 ? Number(((v * 100) / decisions).toFixed(2)) : null);
    const rating =
      sum?.rating !== undefined
        ? sum.rating
        : decisions > 0
          ? metricType === 'prob'
            ? Number(((100 * ratingScoreSum) / decisions).toFixed(2))
            : Number((100 * Math.exp(-RATING_ALPHA * (normLossSum / decisions))).toFixed(2))
          : null;

    const dateMs = extractReviewDateMs(rec);
    const reviewedAtMs =
      rec.created_at && Number.isFinite(rec.created_at) ? rec.created_at : dateMs;
    const gameDateLabel = extractGameDateLabel(rec, dateMs);
    const gameTimeCompact = extractGameTimeCompact(rec, dateMs);
    const { monthKey, dateKey } = formatDateParts(dateMs);
    const platform = detectPlatform(rec);
    const srcText = String(rec.source_name || payload?.source_name || rec.paipu_id || '').trim();
    const isAiPlay =
      platform === 'local' &&
      (/^(?:live-|AI대국-)/i.test(srcText) || /^AI\s*대국/i.test(String(payload?.title_disp || '')));
    const detectedRoom = detectPaipuPlatformAndRoom({
      paipu_url: rec.paipu_url || payload?.paipu_url,
      source_name: rec.source_name || payload?.source_name || rec.paipu_id,
      paipu_id: rec.paipu_id,
      rule_disp: payload?.rule_disp,
      title_disp: payload?.title_disp,
    });
    const roundLength: 'single' | 'east' | 'hanchan' | 'unknown' =
      rec.round_type === 1 || (isAiPlay && /-1국-/i.test(srcText))
        ? 'single'
        : rec.round_type === 2
          ? 'east'
          : rec.round_type === 3
            ? 'hanchan'
            : 'unknown';

    return {
      record: rec,
      id: rec.id,
      paipuId: rec.paipu_id,
      sourceName: rec.source_name || rec.paipu_id,
      paipuUrl: rec.paipu_url || payload?.paipu_url,
      platform,
      roomLabel: detectedRoom.roomLabel || '',
      isAiPlay,
      mode,
      roundLength,
      engine: rec.engine,
      metricType,
      modelVersion: rec.model_version,
      dateMs,
      reviewedAtMs,
      gameDateLabel,
      gameTimeCompact,
      monthKey,
      dateKey,
      seat,
      seatName,
      seatDan: seatMeta?.dan,
      seatWindLabel: (mode === '3p' ? SEAT_WINDS_3P : SEAT_WINDS_4P)[seat] || `Seat ${seat + 1}`,
      opponents,
      finalScores,
      seatScore,
      placement,
      decisions,
      exactMatches,
      top2Matches,
      top3Matches,
      badMoves,
      majorBlunders,
      criticalBlunders,
      rating,
      grade: sum?.grade ?? null,
      matchRate: !isPxr && sum?.match_rate != null ? sum.match_rate : pct(exactMatches),
      badRate: !isPxr && sum?.bad_move_rate != null ? sum.bad_move_rate : pct(badMoves),
      majorRate: !isPxr && sum?.major_blunder_rate != null ? sum.major_blunder_rate : pct(majorBlunders),
      criticalRate: !isPxr && sum?.critical_blunder_rate != null ? sum.critical_blunder_rate : pct(criticalBlunders),
      avgEvLoss: sum?.avg_ev_loss ?? (decisions > 0 ? Number((evLossSum / decisions).toFixed(5)) : null),
      avgNormLoss: sum?.avg_norm_loss ?? (decisions > 0 ? Number((normLossSum / decisions).toFixed(6)) : null),
      avgNativeLoss: decisions > 0 ? Number((nativeLossSum / decisions).toFixed(5)) : null,
      maxNormLoss,
      maxNativeLoss,
      evLossSum,
      normLossSum,
      nativeLossSum,
      nativeLossKind,
      ratingScoreSum,
      discardBlunders,
      riichiBlunders,
      callBlunders,
      playStyle: extractPlayStyleFromPayload(payload, seat),
      excluded: excludedIds.has(rec.id),
    };
  });
}

// ---------------------------------------------------------------------------
// Aggregate Computation
// ---------------------------------------------------------------------------

function aggregateRows(rows: EnrichedReviewRow[], mode: GameMode, metricTypeOverride?: MetricType): AggregateMetrics {
  const valid = rows.filter((r) => r.decisions > 0);
  if (valid.length === 0) {
    return {
      games: 0,
      decisions: 0,
      avgRating: null,
      overallGrade: null,
      avgPlacement: null,
      matchRate: null,
      top2Rate: null,
      top3Rate: null,
      badRate: null,
      majorRate: null,
      criticalRate: null,
      blundersPerGame: null,
      avgNormLoss: null,
      avgEvLoss: null,
      avgNativeLoss: null,
      nativeLossPerGame: null,
    };
  }

  let decisions = 0;
  let exact = 0;
  let top2 = 0;
  let top3 = 0;
  let bad = 0;
  let major = 0;
  let critical = 0;
  let evLossSum = 0;
  let normLossSum = 0;
  let nativeLossSum = 0;
  let maxNormLoss = 0;
  let ratingSum = 0;
  let ratingCnt = 0;
  let placementSum = 0;

  // Deduplicate placement by paipu_id so multi-model reviews of the same game don't weight placement twice
  const seenPlacement = new Set<string>();
  for (const r of valid) {
    decisions += r.decisions;
    exact += r.exactMatches;
    top2 += r.top2Matches;
    top3 += r.top3Matches;
    bad += r.badMoves;
    major += r.majorBlunders;
    critical += r.criticalBlunders;
    evLossSum += r.evLossSum;
    normLossSum += r.normLossSum;
    nativeLossSum += r.nativeLossSum;
    if (r.maxNormLoss > maxNormLoss) maxNormLoss = r.maxNormLoss;
    if (r.rating !== null) {
      ratingSum += r.rating;
      ratingCnt += 1;
    }
    if (!seenPlacement.has(r.paipuId)) {
      seenPlacement.add(r.paipuId);
      placementSum += r.placement;
    }
  }

  const pct = (v: number) => (decisions > 0 ? Number(((v * 100) / decisions).toFixed(1)) : null);
  const avgRating = ratingCnt > 0 ? Number((ratingSum / ratingCnt).toFixed(1)) : null;
  const matchRate = pct(exact);
  const badRate = pct(bad);
  const majorRate = pct(major);
  const criticalRate = pct(critical);
  const avgNormLoss = decisions > 0 ? Number((normLossSum / decisions).toFixed(6)) : null;
  const avgEvLoss = decisions > 0 ? Number((evLossSum / decisions).toFixed(5)) : null;
  const nativeKinds = new Set(valid.map((r) => r.nativeLossKind));
  const avgNativeLoss =
    decisions > 0 && nativeKinds.size === 1 ? Number((nativeLossSum / decisions).toFixed(5)) : null;
  const nativeLossPerGame =
    valid.length > 0 && nativeKinds.size === 1
      ? Number((nativeLossSum / valid.length).toFixed(4))
      : null;

  // Compute overall grade only when all rows share the same metricType & grading scale (PxR vs Miai)
  const metricTypes = new Set(valid.map((r) => r.metricType));
  const effMetric: MetricType | null =
    metricTypeOverride ?? (metricTypes.size === 1 ? valid[0].metricType : null);
  const pxrFlags = new Set(valid.map((r) => isPxrModel(r.engine, r.modelVersion)));
  const sameScale = effMetric !== 'prob' || pxrFlags.size === 1;
  let overallGrade: string | null = null;
  if (effMetric && sameScale && decisions >= 10 && avgRating !== null && avgNormLoss !== null) {
    const idx = computeGradeIndex({
      rating: avgRating,
      badRate: badRate ?? 0,
      majorRate: majorRate ?? 0,
      criticalRate: criticalRate ?? 0,
      matchRate: matchRate ?? 0,
      avgNormLoss,
      maxNormLoss: Math.min(maxNormLoss, avgNormLoss * 12),
      metricType: effMetric,
    });
    const rep = valid[0];
    overallGrade = gradeFromCutoffs(
      idx,
      gradeCutoffsFor(mode, effMetric, rep ? { engine: rep.engine, modelVersion: rep.modelVersion } : undefined),
    );
  }

  return {
    games: valid.length,
    decisions,
    avgRating,
    overallGrade,
    avgPlacement:
      seenPlacement.size > 0 ? Number((placementSum / seenPlacement.size).toFixed(2)) : null,
    matchRate,
    top2Rate: pct(top2),
    top3Rate: pct(top3),
    badRate,
    majorRate,
    criticalRate,
    blundersPerGame: valid.length > 0 ? Number((bad / valid.length).toFixed(2)) : null,
    avgNormLoss,
    avgEvLoss,
    avgNativeLoss,
    nativeLossPerGame,
  };
}

function matchesSearchQuery(row: EnrichedReviewRow, query: string): boolean {
  const q = query.trim();
  if (!q) return true;
  // Support quoted phrases and comma/whitespace OR tokens (Gokujan style)
  const tokens: string[] = [];
  const re = /"([^"]+)"|([^,\s]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q)) !== null) {
    const tok = (m[1] || m[2] || '').trim().toLowerCase();
    if (tok) tokens.push(tok);
  }
  if (!tokens.length) return true;

  const haystack = [
    row.seatName,
    row.seatDan || '',
    ...row.opponents.map((o) => `${o.name} ${o.dan || ''}`),
    row.modelVersion,
    row.platform,
    PLATFORM_LABELS[row.platform],
    row.sourceName,
    row.paipuId,
    row.mode,
    String(row.seatScore),
  ]
    .join(' ')
    .toLowerCase();

  return tokens.some((tok) => haystack.includes(tok));
}

function matchesDateFilter(
  row: EnrichedReviewRow,
  month: string,
  dateFrom: string,
  dateTo: string,
): boolean {
  if (month && row.monthKey !== month) return false;
  if (dateFrom && row.dateKey < dateFrom) return false;
  if (dateTo && row.dateKey > dateTo) return false;
  return true;
}

export function computeLibraryDashboard(
  allRows: EnrichedReviewRow[],
  filter: LibraryFilterState,
  userNicknames: string[],
): LibraryDashboard {
  // Compute facet counts cleanly on base rows (respecting onlyMine & date range for facets where helpful)
  const monthMap = new Map<string, number>();
  const modelMap = new Map<string, { modelVersion: string; mode: GameMode; count: number }>();
  const platformCounts: Record<PlatformId, number> = {
    majsoul: 0,
    tenhou: 0,
    riichicity: 0,
    holojong: 0,
    local: 0,
  };
  const modeCounts: Record<GameMode, number> = { '4p': 0, '3p': 0 };
  const lengthCounts: Record<'single' | 'east' | 'hanchan' | 'unknown', number> = {
    single: 0,
    east: 0,
    hanchan: 0,
    unknown: 0,
  };

  const seenGameKeys = new Set<string>();
  for (const r of allRows) {
    if (filter.onlyMine && userNicknames.length > 0 && !matchesUserNickname(r.seatName, userNicknames, r.platform)) {
      continue;
    }
    const mKey = `${r.mode}::${r.modelVersion}`;
    const prevM = modelMap.get(mKey);
    if (prevM) prevM.count += 1;
    else modelMap.set(mKey, { modelVersion: r.modelVersion, mode: r.mode, count: 1 });

    // Count unique games (paipuId + seat) so 전체 / 4인 / 3인 / 플랫폼 / 월별 counts match the grouped game list 1:1
    const gameKey = `${r.paipuId}::${r.seat}`;
    if (!seenGameKeys.has(gameKey)) {
      seenGameKeys.add(gameKey);
      monthMap.set(r.monthKey, (monthMap.get(r.monthKey) || 0) + 1);
      platformCounts[r.platform] += 1;
      modeCounts[r.mode] += 1;
      lengthCounts[r.roundLength] += 1;
    }
  }

  const filtered = allRows.filter((r) => {
    if (filter.onlyMine && userNicknames.length > 0 && !matchesUserNickname(r.seatName, userNicknames, r.platform)) {
      return false;
    }
    if (!matchesDateFilter(r, filter.month, filter.dateFrom, filter.dateTo)) return false;
    if (filter.mode !== 'all' && r.mode !== filter.mode) return false;
    if (filter.platform !== 'all' && r.platform !== filter.platform) return false;
    if (filter.modelVersion !== 'all' && r.modelVersion !== filter.modelVersion) return false;
    if (filter.roundLength !== 'all' && r.roundLength !== filter.roundLength) return false;
    if (!matchesSearchQuery(r, filter.query)) return false;
    return true;
  });

  // Sort filtered list
  filtered.sort((a, b) => {
    switch (filter.sort) {
      case 'game_recent':
        return b.dateMs - a.dateMs || b.reviewedAtMs - a.reviewedAtMs;
      case 'rating_desc':
        return (b.rating ?? -1) - (a.rating ?? -1) || b.reviewedAtMs - a.reviewedAtMs;
      case 'rating_asc':
        return (a.rating ?? 999) - (b.rating ?? 999) || b.reviewedAtMs - a.reviewedAtMs;
      case 'match_desc':
        return (b.matchRate ?? -1) - (a.matchRate ?? -1) || b.reviewedAtMs - a.reviewedAtMs;
      case 'match_asc':
        return (a.matchRate ?? 999) - (b.matchRate ?? 999) || b.reviewedAtMs - a.reviewedAtMs;
      case 'rank_asc':
        return a.placement - b.placement || b.reviewedAtMs - a.reviewedAtMs;
      case 'rank_desc':
        return b.placement - a.placement || b.reviewedAtMs - a.reviewedAtMs;
      default:
        return b.reviewedAtMs - a.reviewedAtMs || b.dateMs - a.dateMs;
    }
  });

  const included = filtered.filter((r) => !r.excluded);
  const excludedCount = filtered.length - included.length;

  const rows4p = included.filter((r) => r.mode === '4p');
  const rows3p = included.filter((r) => r.mode === '3p');

  // Per-model breakdown (strictly separated by (modelVersion, mode))
  const byModelGroup = new Map<string, EnrichedReviewRow[]>();
  for (const r of included) {
    const k = `${r.mode}::${r.modelVersion}`;
    const arr = byModelGroup.get(k);
    if (arr) arr.push(r);
    else byModelGroup.set(k, [r]);
  }

  const byModel: ModelStatsRow[] = [];
  const weaknessByModel: WeaknessRow[] = [];
  for (const grp of byModelGroup.values()) {
    const sample = grp[0];
    const agg = aggregateRows(grp, sample.mode, sample.metricType);
    byModel.push({
      ...agg,
      modelVersion: sample.modelVersion,
      mode: sample.mode,
      metricType: sample.metricType,
    });
    weaknessByModel.push({
      modelVersion: sample.modelVersion,
      mode: sample.mode,
      games: grp.length,
      discard: grp.reduce((s, x) => s + x.discardBlunders, 0),
      riichi: grp.reduce((s, x) => s + x.riichiBlunders, 0),
      call: grp.reduce((s, x) => s + x.callBlunders, 0),
    });
  }
  byModel.sort((a, b) => b.games - a.games || a.mode.localeCompare(b.mode) || a.modelVersion.localeCompare(b.modelVersion));
  weaknessByModel.sort((a, b) => a.mode.localeCompare(b.mode) || b.games - a.games);

  // Separate 4P / 3P play style (deduplicated by paipuId + seat)
  const buildStyleFor = (list: EnrichedReviewRow[]): PlayStyleSummary => {
    const acc = emptyPlayStyleCounts();
    const seen = new Set<string>();
    for (const r of list) {
      const k = `${r.paipuId}:${r.seat}`;
      if (seen.has(k)) continue;
      seen.add(k);
      addPlayStyle(acc, r.playStyle);
    }
    return finalizePlayStyle(acc);
  };

  return {
    filteredRows: filtered,
    includedCount: included.length,
    excludedCount,
    byMode: {
      '4p': aggregateRows(rows4p, '4p'),
      '3p': aggregateRows(rows3p, '3p'),
    },
    byModel,
    weaknessByModel,
    playStyleByMode: {
      '4p': buildStyleFor(rows4p),
      '3p': buildStyleFor(rows3p),
    },
    availableMonths: Array.from(monthMap.entries())
      .map(([month, count]) => ({ month, count }))
      .sort((a, b) => b.month.localeCompare(a.month)),
    availableModels: Array.from(modelMap.values()).sort(
      (a, b) => b.count - a.count || a.modelVersion.localeCompare(b.modelVersion),
    ),
    platformCounts,
    modeCounts,
    lengthCounts,
  };
}

export function buildLibraryCsv(rows: EnrichedReviewRow[]): string {
  const escCsv = (v: unknown) => {
    let s = String(v ?? '');
    // Neutralize Excel/Sheets CSV formula injection (=, +, -, @, tab, CR) while keeping plain negative numbers
    if (/^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-\d+(?:\.\d+)?$/.test(s))) {
      s = `'${s}`;
    }
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = [
    '날짜',
    '플랫폼',
    '모드',
    '국길이',
    '모델',
    '플레이어',
    '등급',
    '순위',
    '최종점수',
    'AI등급',
    'AI평가',
    '일치율(%)',
    '악수율(%)',
    '대악수율(%)',
    '판단수',
    '패보',
    '링크',
  ];
  const lines = [header.map(escCsv).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.dateKey,
        PLATFORM_LABELS[r.platform],
        r.mode.toUpperCase(),
        r.roundLength === 'single' ? '일국전' : r.roundLength === 'east' ? '동풍전' : r.roundLength === 'hanchan' ? '반장전' : '',
        r.modelVersion,
        r.seatName,
        r.seatDan || '',
        r.placement,
        r.seatScore,
        r.grade || '',
        r.rating ?? '',
        r.matchRate ?? '',
        r.badRate ?? '',
        r.majorRate ?? '',
        r.decisions,
        r.sourceName,
        r.paipuUrl || '',
      ]
        .map(escCsv)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

// ---------------------------------------------------------------------------
// holo-tracker-style AI Analytics Page Computation
// ---------------------------------------------------------------------------

interface BucketAcc {
  n: number;
  match: number;
  minor: number;
  bad: number;
  major: number;
  evSum: number;
  normSum: number;
  nativeSum: number;
  probScoreSum: number;
}

function emptyBucket(): BucketAcc {
  return { n: 0, match: 0, minor: 0, bad: 0, major: 0, evSum: 0, normSum: 0, nativeSum: 0, probScoreSum: 0 };
}

function pushBucket(
  acc: BucketAcc,
  sev: SeverityLevel,
  ev: number,
  nl: number,
  natL: number,
  probRatio: number,
): void {
  acc.n += 1;
  if (sev === 'match') acc.match += 1;
  else if (sev === 'minor') acc.minor += 1;
  if (sev === 'bad' || sev === 'major' || sev === 'critical') acc.bad += 1;
  if (sev === 'major' || sev === 'critical') acc.major += 1;
  acc.evSum += ev;
  acc.normSum += nl;
  acc.nativeSum += natL;
  acc.probScoreSum += probRatio;
}

function finalizeBucket(key: string, acc: BucketAcc, metricType: MetricType): BreakdownBucketStats {
  const n = acc.n;
  const pct = (v: number) => (n > 0 ? Number(((v * 100) / n).toFixed(1)) : null);
  const rating =
    n > 0
      ? metricType === 'prob'
        ? Number(Math.max(0, Math.min(100, (100 * acc.probScoreSum) / n)).toFixed(1))
        : Number(Math.max(0, Math.min(100, 100 * Math.exp(-RATING_ALPHA * (acc.normSum / n)))).toFixed(1))
      : null;
  return {
    key,
    decisions: n,
    rating,
    matchRate: pct(acc.match),
    minorRate: pct(acc.minor),
    badRate: pct(acc.bad),
    majorRate: pct(acc.major),
    avgNormLoss: n > 0 ? Number((acc.normSum / n).toFixed(6)) : null,
    avgEvLoss: n > 0 ? Number((acc.evSum / n).toFixed(5)) : null,
    avgNativeLoss: n > 0 ? Number((acc.nativeSum / n).toFixed(5)) : null,
  };
}

function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    const vx = xs[i] - mx;
    const vy = ys[i] - my;
    num += vx * vy;
    dx += vx * vx;
    dy += vy * vy;
  }
  const den = Math.sqrt(dx * dy);
  if (den <= 1e-9) return null;
  return Number((num / den).toFixed(3));
}

function extractDealInProbs(dec: ReviewDecision): { actualDealIn: number | null; bestDealIn: number | null } {
  const cands = dec.candidates || [];
  let actualDi: number | null = null;
  let bestDi: number | null = null;
  if (cands[0] && typeof cands[0].deal_in === 'number') {
    bestDi = Number(cands[0].deal_in);
  }
  if (dec.actual_rank >= 1 && dec.actual_rank <= cands.length) {
    const ac = cands[dec.actual_rank - 1];
    if (ac && typeof ac.deal_in === 'number') actualDi = Number(ac.deal_in);
  }
  if (actualDi === null) {
    const found = cands.find((c) => c.action === dec.actual && typeof c.deal_in === 'number');
    if (found && typeof found.deal_in === 'number') actualDi = Number(found.deal_in);
  }
  return { actualDealIn: actualDi, bestDealIn: bestDi };
}

export function computeAiAnalytics(
  allRows: EnrichedReviewRow[],
  opts: {
    mode: GameMode;
    modelVersion: string; // '' = auto pick most reviewed model
    compareModelA?: string;
    compareModelB?: string;
    platform: 'all' | PlatformId;
    month: string;
    dateFrom: string;
    dateTo: string;
    roundLength: RoundLengthFilter;
    onlyMine: boolean;
    userNicknames: string[];
  },
): AiAnalyticsResult {
  const mode = opts.mode;
  const pnum = mode === '3p' ? 3 : 4;

  // Base rows for this mode + period + platform + roundLength + onlyMine (excluding toggled-off games)
  const modeRows = allRows.filter((r) => {
    if (r.excluded) return false;
    if (r.mode !== mode) return false;
    if (opts.onlyMine && opts.userNicknames.length > 0 && !matchesUserNickname(r.seatName, opts.userNicknames, r.platform)) {
      return false;
    }
    if (!matchesDateFilter(r, opts.month, opts.dateFrom, opts.dateTo)) return false;
    if (opts.platform !== 'all' && r.platform !== opts.platform) return false;
    if (opts.roundLength !== 'all' && r.roundLength !== opts.roundLength) return false;
    return true;
  });

  // Available models in this mode & scope
  const modelBuckets = new Map<string, EnrichedReviewRow[]>();
  for (const r of modeRows) {
    const arr = modelBuckets.get(r.modelVersion);
    if (arr) arr.push(r);
    else modelBuckets.set(r.modelVersion, [r]);
  }
  const availableModels = Array.from(modelBuckets.entries())
    .map(([modelVersion, list]) => {
      const agg = aggregateRows(list, mode);
      return { modelVersion, count: list.length, avgRating: agg.avgRating };
    })
    .sort((a, b) => b.count - a.count || a.modelVersion.localeCompare(b.modelVersion));

  const chosenModel =
    opts.modelVersion && modelBuckets.has(opts.modelVersion)
      ? opts.modelVersion
      : availableModels[0]?.modelVersion || '';

  const activeRows = chosenModel ? modelBuckets.get(chosenModel) || [] : [];
  const engine: EngineKind = activeRows[0]?.engine ?? 'prism';
  const metricType: MetricType = activeRows[0]?.metricType ?? 'ev';
  const nativeLossKind: NativeLossKind =
    activeRows[0]?.nativeLossKind ?? nativeLossKindFor(engine, chosenModel, metricType);
  const kpiBase = aggregateRows(activeRows, mode, metricType);

  // Chronological trend
  const chronoRows = [...activeRows].sort((a, b) => a.dateMs - b.dateMs || a.record.created_at - b.record.created_at);
  const trend: AnalyticsTrendPoint[] = chronoRows
    .filter((r) => r.rating !== null)
    .map((r) => ({
      reviewId: r.id,
      paipuId: r.paipuId,
      seat: r.seat,
      dateMs: r.dateMs,
      sourceName: r.sourceName,
      platform: r.platform,
      rating: r.rating as number,
      grade: r.grade,
      rank: r.placement,
      matchRate: r.matchRate,
      badRate: r.badRate,
    }));

  // Placement breakdown
  const byRank: Record<number, AggregateMetrics> = {};
  for (let rk = 1; rk <= pnum; rk++) {
    byRank[rk] = aggregateRows(
      activeRows.filter((r) => r.placement === rk),
      mode,
      metricType,
    );
  }

  // Rating histogram
  const histogram: Record<string, number> = {
    '<70': 0,
    '70-75': 0,
    '75-80': 0,
    '80-85': 0,
    '85-90': 0,
    '90-95': 0,
    '95+': 0,
  };
  for (const pt of trend) {
    if (pt.rating < 70) histogram['<70'] += 1;
    else if (pt.rating < 75) histogram['70-75'] += 1;
    else if (pt.rating < 80) histogram['75-80'] += 1;
    else if (pt.rating < 85) histogram['80-85'] += 1;
    else if (pt.rating < 90) histogram['85-90'] += 1;
    else if (pt.rating < 95) histogram['90-95'] += 1;
    else histogram['95+'] += 1;
  }

  // Decision-level breakdowns, tendencies, divergences & risky discards
  const byCat: Record<string, BucketAcc> = {
    discard: emptyBucket(),
    call: emptyBucket(),
    riichi: emptyBucket(),
    kita: emptyBucket(),
    agari: emptyBucket(),
  };
  const byStage: Record<'early' | 'mid' | 'late', BucketAcc> = {
    early: emptyBucket(),
    mid: emptyBucket(),
    late: emptyBucket(),
  };
  const bySit: Record<'facing_riichi' | 'oya' | 'ko' | 'all_last', BucketAcc> = {
    facing_riichi: emptyBucket(),
    oya: emptyBucket(),
    ko: emptyBucket(),
    all_last: emptyBucket(),
  };

  let riichiOpps = 0;
  let riichiActualCnt = 0;
  let riichiAiProbSum = 0;
  let overRiichis = 0;
  let underRiichis = 0;

  let callOpps = 0;
  let callActualCnt = 0;
  let callAiProbSum = 0;
  let overCalls = 0;
  let underCalls = 0;

  let dealInBlunders = 0;
  const dealInBlunderItems: AiAnalyticsResult['style']['dealInBlunderItems'] = [];
  let totalBadMoves = 0;
  let worstMoveLoss = 0;
  let worstNativeLoss = 0;

  const allBadDivergences: AnalyticsDivergenceItem[] = [];
  const allRisky: AnalyticsDivergenceItem[] = [];
  const styleAcc = emptyPlayStyleCounts();
  const seenStyle = new Set<string>();

  for (const r of activeRows) {
    const sk = `${r.paipuId}:${r.seat}`;
    if (!seenStyle.has(sk)) {
      seenStyle.add(sk);
      addPlayStyle(styleAcc, r.playStyle);
    }

    const payload = r.record.payload;
    const lastRoundNo =
      payload.round_type === 2 ? (mode === '3p' ? 2 : 3) : mode === '3p' ? 6 : 7;

    for (let rIdx = 0; rIdx < (payload.rounds || []).length; rIdx++) {
      const rnd = payload.rounds[rIdx];
      const roundIsAllLast = rnd.round_no >= lastRoundNo;
      const riichiFirstStep = new Map<number, number>();
      for (let ei = 0; ei < (rnd.events || []).length; ei++) {
        const ev = rnd.events[ei];
        if ((ev.type === 'reach_accepted' || ev.type === 'reach') && typeof ev.actor === 'number') {
          if (!riichiFirstStep.has(ev.actor)) riichiFirstStep.set(ev.actor, ei);
        }
      }

      for (const dec of rnd.decisions || []) {
        if (Number(dec.seat ?? -1) !== r.seat) continue;
        const sev: SeverityLevel = effectiveDecisionSeverity(dec, mode, metricType, r.engine, r.modelVersion);
        const ev = Math.max(0, Number(dec.ev_loss || 0));
        const nl = decisionNormLoss(dec, mode, metricType);
        const natL = decisionNativeLoss(dec, mode, r.engine, r.modelVersion, r.metricType);
        const pRatio = metricType === 'prob' ? decisionProbRatio(dec) : 1.0;

        if (nl > worstMoveLoss) worstMoveLoss = nl;
        if (natL > worstNativeLoss) worstNativeLoss = natL;

        const cands = dec.candidates || [];
        const hasRiichiOpt =
          dec.category === 'riichi' ||
          isRiichiActionStr(dec.actual) ||
          isRiichiActionStr(dec.best) ||
          cands.some((c) => isRiichiActionStr(c.action));
        const hasCallOpt =
          dec.category === 'call' ||
          Boolean(dec.trigger_pai) ||
          cands.some((c) => isCallActionStr(c.action) && c.action !== 'skip' && c.action !== 'pass');

        const catKey =
          dec.category === 'agari'
            ? 'agari'
            : dec.category === 'kita'
              ? 'kita'
              : hasRiichiOpt
                ? 'riichi'
                : hasCallOpt
                  ? 'call'
                  : 'discard';
        pushBucket(byCat[catKey], sev, ev, nl, natL, pRatio);

        const stageKey: 'early' | 'mid' | 'late' =
          dec.turn <= 6 ? 'early' : dec.turn <= 12 ? 'mid' : 'late';
        pushBucket(byStage[stageKey], sev, ev, nl, natL, pRatio);

        let facingRiichi = Boolean(dec.facing_riichi);
        if (!facingRiichi && Array.isArray(dec.context?.riichi_seats)) {
          facingRiichi = dec.context!.riichi_seats.some((s) => Number(s) !== r.seat);
        }
        if (!facingRiichi && riichiFirstStep.size > 0) {
          for (const [rs, rStep] of riichiFirstStep.entries()) {
            if (rs !== r.seat && rStep < dec.step_idx) {
              facingRiichi = true;
              break;
            }
          }
        }
        const isOya = Boolean(dec.is_oya) || r.seat === rnd.oya;
        const isAllLast = Boolean(dec.is_all_last) || roundIsAllLast;

        if (facingRiichi) pushBucket(bySit.facing_riichi, sev, ev, nl, natL, pRatio);
        if (isOya) pushBucket(bySit.oya, sev, ev, nl, natL, pRatio);
        else pushBucket(bySit.ko, sev, ev, nl, natL, pRatio);
        if (isAllLast) pushBucket(bySit.all_last, sev, ev, nl, natL, pRatio);

        // Tendencies: Riichi when able to riichi
        if (hasRiichiOpt) {
          riichiOpps += 1;
          const actR = isRiichiActionStr(dec.actual);
          const bestR = isRiichiActionStr(dec.best);
          if (actR) riichiActualCnt += 1;
          const rProbSum = cands
            .filter((c) => isRiichiActionStr(c.action))
            .reduce((s, c) => s + Math.max(0, Number(c.prob || 0)), 0);
          riichiAiProbSum += cands.length > 0 ? Math.min(1, rProbSum) : bestR ? 1 : 0;
          if (actR && !bestR && isBadSeverity(sev)) overRiichis += 1;
          if (!actR && bestR && isBadSeverity(sev)) underRiichis += 1;
        }

        // Tendencies: Call when able to call
        if (hasCallOpt) {
          callOpps += 1;
          const actCalled = isCallActionStr(dec.actual) && dec.actual !== 'skip' && dec.actual !== 'pass';
          const bestCalled = isCallActionStr(dec.best) && dec.best !== 'skip' && dec.best !== 'pass';
          if (actCalled) callActualCnt += 1;
          const cProbSum = cands
            .filter((c) => isCallActionStr(c.action) && c.action !== 'skip' && c.action !== 'pass')
            .reduce((s, c) => s + Math.max(0, Number(c.prob || 0)), 0);
          callAiProbSum += cands.length > 0 ? Math.min(1, cProbSum) : bestCalled ? 1 : 0;
          if (actCalled && !bestCalled && isBadSeverity(sev)) overCalls += 1;
          if (!actCalled && bestCalled && isBadSeverity(sev)) underCalls += 1;
        }

        if (isBadSeverity(sev)) {
          totalBadMoves += 1;
          if (dec.led_to_deal_in) {
            dealInBlunders += 1;
            dealInBlunderItems.push({
              reviewId: r.id,
              seat: r.seat,
              roundIdx: rIdx,
              roundNo: rnd.round_no,
              honba: rnd.honba,
              stepIdx: dec.step_idx,
              turn: dec.turn,
              dateMs: r.dateMs,
            });
          }
          const di = extractDealInProbs(dec);
          const divItem: AnalyticsDivergenceItem = {
            reviewId: r.id,
            paipuId: r.paipuId,
            sourceName: r.sourceName,
            platform: r.platform,
            mode,
            modelVersion: r.modelVersion,
            metricType,
            seat: r.seat,
            seatName: r.seatName,
            roundIdx: rIdx,
            roundNo: rnd.round_no,
            honba: rnd.honba,
            stepIdx: dec.step_idx,
            turn: dec.turn,
            category: catKey,
            actual: dec.actual,
            best: dec.best,
            severity: sev,
            evLoss: ev,
            normLoss: nl,
            nativeLoss: natL,
            nativeLossKind: r.nativeLossKind,
            prob: Number(dec.prob || 0),
            bestProb: Number(dec.best_prob ?? cands[0]?.prob ?? 0),
            ledToDealIn: Boolean(dec.led_to_deal_in),
            facingRiichi,
            isAllLast,
            actualDealIn: di.actualDealIn,
            bestDealIn: di.bestDealIn,
            dateMs: r.dateMs,
          };
          allBadDivergences.push(divItem);
          if (
            dec.led_to_deal_in ||
            (di.actualDealIn !== null && di.actualDealIn >= 0.08 && (di.bestDealIn === null || di.actualDealIn - di.bestDealIn >= 0.03))
          ) {
            allRisky.push(divItem);
          }
        }
      }
    }
  }

  const riichiActualRate = riichiOpps > 0 ? Number(((riichiActualCnt * 100) / riichiOpps).toFixed(1)) : null;
  const riichiAiRate = riichiOpps > 0 ? Number(((riichiAiProbSum * 100) / riichiOpps).toFixed(1)) : null;
  const callActualRate = callOpps > 0 ? Number(((callActualCnt * 100) / callOpps).toFixed(1)) : null;
  const callAiRate = callOpps > 0 ? Number(((callAiProbSum * 100) / callOpps).toFixed(1)) : null;

  const classifyTendency = (act: number | null, ai: number | null): 'aggressive' | 'passive' | 'balanced' => {
    if (act === null || ai === null) return 'balanced';
    const diff = act - ai;
    if (diff >= 5) return 'aggressive';
    if (diff <= -5) return 'passive';
    return 'balanced';
  };

  let bestGame: AnalyticsTrendPoint | null = null;
  let worstGame: AnalyticsTrendPoint | null = null;
  for (const pt of trend) {
    if (!bestGame || pt.rating > bestGame.rating) bestGame = pt;
    if (!worstGame || pt.rating < worstGame.rating) worstGame = pt;
  }

  allBadDivergences.sort((a, b) => b.nativeLoss - a.nativeLoss || b.normLoss - a.normLoss || b.dateMs - a.dateMs);
  allRisky.sort(
    (a, b) =>
      Number(b.ledToDealIn) - Number(a.ledToDealIn) ||
      (b.actualDealIn ?? 0) - (a.actualDealIn ?? 0) ||
      b.nativeLoss - a.nativeLoss ||
      b.normLoss - a.normLoss,
  );

  // Model-vs-Model comparison when >= 2 models exist in this mode
  let comparison: ModelComparisonResult | null = null;
  if (availableModels.length >= 2) {
    const modelA =
      opts.compareModelA && modelBuckets.has(opts.compareModelA)
        ? opts.compareModelA
        : availableModels[0].modelVersion;
    const modelB =
      opts.compareModelB && modelBuckets.has(opts.compareModelB) && opts.compareModelB !== modelA
        ? opts.compareModelB
        : availableModels.find((m) => m.modelVersion !== modelA)?.modelVersion || availableModels[1].modelVersion;

    const rowsA = modelBuckets.get(modelA) || [];
    const rowsB = modelBuckets.get(modelB) || [];
    const mapB = new Map<string, EnrichedReviewRow>();
    for (const rb of rowsB) {
      mapB.set(`${rb.paipuId}:${rb.seat}`, rb);
    }

    const sharedPairs: { a: EnrichedReviewRow; b: EnrichedReviewRow }[] = [];
    for (const ra of rowsA) {
      const rb = mapB.get(`${ra.paipuId}:${ra.seat}`);
      if (rb) sharedPairs.push({ a: ra, b: rb });
    }
    sharedPairs.sort((x, y) => x.a.dateMs - y.a.dateMs);

    const scopeA = sharedPairs.length > 0 ? sharedPairs.map((p) => p.a) : rowsA;
    const scopeB = sharedPairs.length > 0 ? sharedPairs.map((p) => p.b) : rowsB;
    const statsA = aggregateRows(scopeA, mode, scopeA[0]?.metricType);
    const statsB = aggregateRows(scopeB, mode, scopeB[0]?.metricType);

    const xs = sharedPairs.filter((p) => p.a.rating !== null && p.b.rating !== null).map((p) => p.a.rating as number);
    const ys = sharedPairs.filter((p) => p.a.rating !== null && p.b.rating !== null).map((p) => p.b.rating as number);

    comparison = {
      modelA,
      modelB,
      nativeLossKindA:
        rowsA[0]?.nativeLossKind ?? nativeLossKindFor(rowsA[0]?.engine ?? 'prism', modelA, rowsA[0]?.metricType ?? 'ev'),
      nativeLossKindB:
        rowsB[0]?.nativeLossKind ?? nativeLossKindFor(rowsB[0]?.engine ?? 'prism', modelB, rowsB[0]?.metricType ?? 'ev'),
      sharedCount: sharedPairs.length,
      countA: rowsA.length,
      countB: rowsB.length,
      statsA,
      statsB,
      ratingDiff:
        statsA.avgRating !== null && statsB.avgRating !== null
          ? Number((statsB.avgRating - statsA.avgRating).toFixed(1))
          : null,
      matchDiff:
        statsA.matchRate !== null && statsB.matchRate !== null
          ? Number((statsB.matchRate - statsA.matchRate).toFixed(1))
          : null,
      badDiff:
        statsA.badRate !== null && statsB.badRate !== null
          ? Number((statsB.badRate - statsA.badRate).toFixed(1))
          : null,
      correlation: pearsonCorrelation(xs, ys),
      sharedGames: sharedPairs.map(({ a, b }) => ({
        paipuId: a.paipuId,
        dateMs: a.dateMs,
        sourceName: a.sourceName,
        platform: a.platform,
        rank: a.placement,
        seat: a.seat,
        reviewIdA: a.id,
        reviewIdB: b.id,
        ratingA: a.rating ?? 0,
        ratingB: b.rating ?? 0,
        gradeA: a.grade,
        gradeB: b.grade,
        matchA: a.matchRate,
        matchB: b.matchRate,
        badA: a.badRate,
        badB: b.badRate,
      })),
    };
  }

  return {
    mode,
    modelVersion: chosenModel,
    engine,
    metricType,
    nativeLossKind,
    availableModels,
    kpi: {
      ...kpiBase,
      worstMoveLoss: Number((worstMoveLoss * 1000).toFixed(1)),
      worstNativeLoss: Number(worstNativeLoss.toFixed(5)),
      dealInBlunders,
      dealInBlunderRate:
        totalBadMoves > 0 ? Number(((dealInBlunders * 100) / totalBadMoves).toFixed(1)) : null,
    },
    trend,
    byRank,
    style: {
      riichiOpps,
      riichiActualRate,
      riichiAiRate,
      overRiichis,
      underRiichis,
      riichiTendency: classifyTendency(riichiActualRate, riichiAiRate),
      callOpps,
      callActualRate,
      callAiRate,
      overCalls,
      underCalls,
      callTendency: classifyTendency(callActualRate, callAiRate),
      dealInBlunders,
      dealInBlunderRate:
        totalBadMoves > 0 ? Number(((dealInBlunders * 100) / totalBadMoves).toFixed(1)) : null,
      dealInBlunderItems: [...dealInBlunderItems]
        .sort((a, b) => b.dateMs - a.dateMs || b.roundNo - a.roundNo || b.stepIdx - a.stepIdx)
        .slice(0, 6),
      bestGame,
      worstGame,
    },
    histogram,
    breakdown: {
      byCategory: {
        discard: finalizeBucket('discard', byCat.discard, metricType),
        call: finalizeBucket('call', byCat.call, metricType),
        riichi: finalizeBucket('riichi', byCat.riichi, metricType),
        kita: finalizeBucket('kita', byCat.kita, metricType),
        agari: finalizeBucket('agari', byCat.agari, metricType),
      },
      byStage: {
        early: finalizeBucket('early', byStage.early, metricType),
        mid: finalizeBucket('mid', byStage.mid, metricType),
        late: finalizeBucket('late', byStage.late, metricType),
      },
      bySituation: {
        facing_riichi: finalizeBucket('facing_riichi', bySit.facing_riichi, metricType),
        oya: finalizeBucket('oya', bySit.oya, metricType),
        ko: finalizeBucket('ko', bySit.ko, metricType),
        all_last: finalizeBucket('all_last', bySit.all_last, metricType),
      },
    },
    topBlunders: allBadDivergences.slice(0, 12),
    riskyDiscards: allRisky.slice(0, 12),
    playStyle: finalizePlayStyle(styleAcc),
    comparison,
    rows: [...activeRows].sort((a, b) => b.reviewedAtMs - a.reviewedAtMs || b.dateMs - a.dateMs),
  };
}

export { PLATFORM_ORDER };
