import { sortMjaiTiles } from './boardEdit.ts';
import { detectPlatform, type PlatformId } from './analytics.ts';
import { effectiveDecisionSeverity } from './summary.ts';
import type { EngineKind, GameMode, ReviewDecision, SeverityLevel } from './types.ts';
import type { StoredReviewRecord } from '../storage/reviewLibrary.ts';
import { matchesUserNickname } from '../storage/userProfile.ts';

export interface BlunderEntry {
  key: string;
  reviewId: string;
  paipuId: string;
  sourceName: string;
  platform: PlatformId;
  mode: GameMode;
  engine: EngineKind;
  modelVersion: string;
  roundIdx: number;
  roundNo: number;
  honba: number;
  seat: number;
  seatName: string;
  stepIdx: number;
  turn: number;
  category: string;
  actual: string;
  best: string;
  severity: SeverityLevel;
  evLoss: number;
  normLoss: number;
  prob: number;
  bestProb: number;
  ledToDealIn: boolean;
  facingRiichi: boolean;
  isOya: boolean;
  isAllLast: boolean;
  hasRiichiOption: boolean;
  isRiichiKeep: boolean;
  isCallScene: boolean;
  hand: string[];
  drawn: string | null;
  dora: string[];
  consensusModels: string[];
  createdAt: number;
}

export interface BlunderFilter {
  nicknames: string[];
  onlyMyNicknames: boolean;
  mode: 'all' | '4p' | '3p';
  severity: 'all' | 'major' | 'consensus';
  sort: 'recent' | 'loss';
}

export type QuizCategoryFilter =
  | 'all'
  | 'discard'
  | 'call'
  | 'riichi'
  | 'riichi_keep'
  | 'agari'
  | 'kita';

export type QuizSituationFilter =
  | 'all'
  | 'facing_riichi'
  | 'deal_in'
  | 'defense'
  | 'all_last';

export type QuizTurnStageFilter = 'all' | 'early' | 'mid' | 'late';

export type QuizSeverityFilter = 'any' | 'minor' | 'bad' | 'major' | 'consensus';

export interface QuizDeckFilter {
  source: 'all' | 'mine' | 'bookmarks';
  nicknames: string[];
  bookmarkKeys?: Set<string>;
  mode: 'all' | '4p' | '3p';
  severity: QuizSeverityFilter;
  category: QuizCategoryFilter;
  situation: QuizSituationFilter;
  turnStage: QuizTurnStageFilter;
  modelVersion: string;
  paipuId: string;
  paipuIds?: Set<string>;
  sort: 'random' | 'loss' | 'recent';
}

const SEV_RANK: Record<SeverityLevel, number> = {
  critical: 4,
  major: 3,
  bad: 2,
  minor: 1,
  match: 0,
};

const WIND_CHARS = ['東', '南', '西', '北'] as const;

export function formatRoundLabel(roundNo: number, honba: number): string {
  const w = WIND_CHARS[Math.floor(roundNo / 4) % 4] ?? '東';
  const k = (roundNo % 4) + 1;
  return honba > 0 ? `${w}${k}局 ${honba}本場` : `${w}${k}局`;
}

function isBlunderSeverity(sev: SeverityLevel | undefined): sev is SeverityLevel {
  return sev === 'bad' || sev === 'major' || sev === 'critical';
}

function isCallAction(act: string): boolean {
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

function isRiichiAction(act: string): boolean {
  const s = String(act || '').toLowerCase();
  return s === 'riichi' || s.startsWith('riichi:');
}

function classifyDecisionScenes(dec: ReviewDecision): {
  hasRiichiOption: boolean;
  isRiichiKeep: boolean;
  isCallScene: boolean;
} {
  const cands = dec.candidates || [];
  const riichiTiles = new Set<string>();
  let anyRiichiCand = false;
  let anyCallCand = false;
  for (const c of cands) {
    const a = String(c.action || '');
    if (isRiichiAction(a)) {
      anyRiichiCand = true;
      const m = /^riichi:(.+)$/i.exec(a);
      if (m) riichiTiles.add(m[1]);
    }
    if (isCallAction(a) && a !== 'skip' && a !== 'pass') {
      anyCallCand = true;
    }
  }
  const hasRiichiOption =
    dec.category === 'riichi' ||
    isRiichiAction(dec.actual) ||
    isRiichiAction(dec.best) ||
    anyRiichiCand;

  const isClosed = !(Array.isArray(dec.context?.melds) && dec.context!.melds.length > 0);
  const actIsRiichi = isRiichiAction(dec.actual);
  const bestIsRiichi = isRiichiAction(dec.best);
  const actTile = dec.actual.replace(/^riichi:/i, '');
  const bestTile = dec.best.replace(/^riichi:/i, '');
  // Closed tenpai-keeping spot: riichi is legal, and both actual & best keep tenpai (riichi or dama on a tenpai-keeping tile)
  const isRiichiKeep =
    hasRiichiOption &&
    isClosed &&
    !dec.facing_riichi &&
    (actIsRiichi || bestIsRiichi) &&
    (riichiTiles.size === 0 || (riichiTiles.has(actTile) && riichiTiles.has(bestTile)));

  const isCallScene =
    dec.category === 'call' ||
    Boolean(dec.trigger_pai) ||
    isCallAction(dec.actual) ||
    isCallAction(dec.best) ||
    anyCallCand;

  return { hasRiichiOption, isRiichiKeep, isCallScene };
}

function decisionNormLoss(dec: ReviewDecision, mode: GameMode, isProb: boolean): number {
  if (typeof dec.norm_loss === 'number' && Number.isFinite(dec.norm_loss)) {
    return dec.norm_loss;
  }
  const ev = Math.max(0, Number(dec.ev_loss || 0));
  if (isProb) return ev * 0.00063;
  return ev / (mode === '3p' ? 2.0 : 5 / 3);
}

export function extractQuizMomentsFromRecords(records: StoredReviewRecord[]): BlunderEntry[] {
  // Group identical moments across models so multi-model reviews deduplicate cleanly
  // and record consensus models.
  const grouped = new Map<string, BlunderEntry>();

  for (const rec of records) {
    const rev = rec.payload;
    if (!rev || !Array.isArray(rev.rounds)) continue;
    const isProb =
      rev.metric_type === 'prob' || rev.engine === 'miai' || rev.engine === 'pxr' || rev.engine === 'custom';

    const lastRoundNo =
      rev.round_type === 2
        ? rev.mode === '3p'
          ? 2
          : 3
        : rev.mode === '3p'
          ? 6
          : 7;

    for (let rIdx = 0; rIdx < rev.rounds.length; rIdx++) {
      const rnd = rev.rounds[rIdx];
      const decs = rnd.decisions || [];
      const roundIsAllLast = rnd.round_no >= lastRoundNo;

      // Precompute first riichi step per seat from round events as a fallback for older/Prism reviews
      const riichiFirstStep = new Map<number, number>();
      if (Array.isArray(rnd.events)) {
        for (let ei = 0; ei < rnd.events.length; ei++) {
          const ev = rnd.events[ei];
          if ((ev.type === 'reach_accepted' || ev.type === 'reach') && typeof ev.actor === 'number') {
            if (!riichiFirstStep.has(ev.actor)) riichiFirstStep.set(ev.actor, ei);
          }
        }
      }

      for (const dec of decs) {
        const sev: SeverityLevel = effectiveDecisionSeverity(
          dec,
          rev.mode,
          isProb ? 'prob' : 'ev',
          rev.engine,
          rev.model_version,
        );
        if (!isBlunderSeverity(sev) && (dec.candidates?.length ?? 0) < 2) continue;
        const seat = Number(dec.seat ?? 0);
        const seatName = rev.seats?.[seat]?.nickname || `Player ${seat + 1}`;
        const key = `${rev.paipu_id}:${rIdx}:${dec.step_idx}:${seat}`;
        const normLoss = decisionNormLoss(dec, rev.mode, isProb);

        let facingRiichi = Boolean(dec.facing_riichi);
        if (!facingRiichi && Array.isArray(dec.context?.riichi_seats)) {
          facingRiichi = dec.context!.riichi_seats.some((s) => Number(s) !== seat);
        }
        if (!facingRiichi && riichiFirstStep.size > 0) {
          for (const [rSeat, rStep] of riichiFirstStep.entries()) {
            if (rSeat !== seat && rStep < dec.step_idx) {
              facingRiichi = true;
              break;
            }
          }
        }
        const isOya = Boolean(dec.is_oya) || seat === rnd.oya;
        const isAllLast = Boolean(dec.is_all_last) || roundIsAllLast;
        const scenes = classifyDecisionScenes({ ...dec, facing_riichi: facingRiichi });

        const existing = grouped.get(key);
        if (existing) {
          if (isBlunderSeverity(sev) && !existing.consensusModels.includes(rev.model_version)) {
            existing.consensusModels.push(rev.model_version);
          }
          existing.hasRiichiOption = existing.hasRiichiOption || scenes.hasRiichiOption;
          existing.isRiichiKeep = existing.isRiichiKeep || scenes.isRiichiKeep;
          existing.isCallScene = existing.isCallScene || scenes.isCallScene;
          existing.facingRiichi = existing.facingRiichi || facingRiichi;
          existing.isOya = existing.isOya || isOya;
          existing.isAllLast = existing.isAllLast || isAllLast;
          existing.ledToDealIn = existing.ledToDealIn || Boolean(dec.led_to_deal_in);
          // Prefer higher severity or higher normalized loss as representative entry
          if (
            SEV_RANK[sev] > SEV_RANK[existing.severity] ||
            (SEV_RANK[sev] === SEV_RANK[existing.severity] && normLoss > existing.normLoss)
          ) {
            existing.reviewId = rec.id;
            existing.engine = rev.engine;
            existing.modelVersion = rev.model_version;
            existing.severity = sev;
            existing.evLoss = dec.ev_loss;
            existing.normLoss = normLoss;
            existing.prob = dec.prob;
            existing.bestProb = dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0;
            existing.best = dec.best;
          }
          continue;
        }

        const rawHand = Array.isArray(dec.context?.hand) ? dec.context!.hand : [];
        const drawn = dec.context?.drawn ?? null;
        const mainHand = [...rawHand];
        if (drawn) {
          const di = mainHand.lastIndexOf(drawn);
          if (di >= 0 && mainHand.length % 3 === 2) {
            mainHand.splice(di, 1);
          }
        }

        grouped.set(key, {
          key,
          reviewId: rec.id,
          paipuId: rev.paipu_id,
          sourceName: rec.source_name || rev.source_name || rev.paipu_id,
          platform: detectPlatform(rec),
          mode: rev.mode,
          engine: rev.engine,
          modelVersion: rev.model_version,
          roundIdx: rIdx,
          roundNo: rnd.round_no,
          honba: rnd.honba,
          seat,
          seatName,
          stepIdx: dec.step_idx,
          turn: dec.turn,
          category: dec.category,
          actual: dec.actual,
          best: dec.best,
          severity: sev,
          evLoss: dec.ev_loss,
          normLoss,
          prob: dec.prob,
          bestProb: dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0,
          ledToDealIn: Boolean(dec.led_to_deal_in),
          facingRiichi,
          isOya,
          isAllLast,
          hasRiichiOption: scenes.hasRiichiOption,
          isRiichiKeep: scenes.isRiichiKeep,
          isCallScene: scenes.isCallScene,
          hand: sortMjaiTiles(mainHand),
          drawn,
          dora: Array.isArray(dec.context?.dora) ? dec.context!.dora : [],
          consensusModels: isBlunderSeverity(sev) ? [rev.model_version] : [],
          createdAt: rec.created_at,
        });
      }
    }
  }

  return Array.from(grouped.values());
}

export function extractBlundersFromRecords(records: StoredReviewRecord[]): BlunderEntry[] {
  return extractQuizMomentsFromRecords(records).filter((b) => isBlunderSeverity(b.severity));
}

export function filterQuizMoments(items: BlunderEntry[], filter: QuizDeckFilter): BlunderEntry[] {
  const out = items.filter((b) => {
    if (filter.mode !== 'all' && b.mode !== filter.mode) return false;
    if (filter.source === 'bookmarks') {
      if (!filter.bookmarkKeys || !filter.bookmarkKeys.has(b.key)) return false;
    } else if (filter.source === 'mine' && filter.nicknames.length > 0) {
      if (!matchesUserNickname(b.seatName, filter.nicknames, b.platform)) return false;
    }

    if (filter.source !== 'bookmarks') {
      if (filter.severity === 'minor' && b.severity === 'match') return false;
      if (filter.severity === 'bad' && !isBlunderSeverity(b.severity)) return false;
      if (filter.severity === 'major' && b.severity !== 'major' && b.severity !== 'critical') return false;
      if (filter.severity === 'consensus' && (!isBlunderSeverity(b.severity) || b.consensusModels.length < 2)) {
        return false;
      }
    }

    if (filter.category !== 'all') {
      if (filter.category === 'call' && !b.isCallScene) return false;
      else if (filter.category === 'riichi' && !b.hasRiichiOption) return false;
      else if (filter.category === 'riichi_keep' && !b.isRiichiKeep) return false;
      else if (filter.category === 'discard' && (b.category !== 'discard' || b.isCallScene)) return false;
      else if (filter.category === 'agari' && b.category !== 'agari') return false;
      else if (filter.category === 'kita' && b.category !== 'kita') return false;
    }

    if (filter.situation !== 'all') {
      if (filter.situation === 'facing_riichi' && !b.facingRiichi) return false;
      if (filter.situation === 'deal_in' && !b.ledToDealIn) return false;
      if (filter.situation === 'defense' && !b.facingRiichi && !b.ledToDealIn) return false;
      if (filter.situation === 'all_last' && !b.isAllLast) return false;
    }

    if (filter.turnStage !== 'all') {
      if (filter.turnStage === 'early' && b.turn > 6) return false;
      if (filter.turnStage === 'mid' && (b.turn < 7 || b.turn > 11)) return false;
      if (filter.turnStage === 'late' && b.turn < 12) return false;
    }

    if (filter.modelVersion !== 'all') {
      if (b.modelVersion !== filter.modelVersion && !b.consensusModels.includes(filter.modelVersion)) {
        return false;
      }
    }
    if (filter.paipuIds && filter.paipuIds.size > 0) {
      if (!filter.paipuIds.has(b.paipuId)) return false;
    } else if (filter.paipuId !== 'all' && b.paipuId !== filter.paipuId) {
      return false;
    }
    return true;
  });

  if (filter.sort === 'loss') {
    out.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.normLoss - a.normLoss);
  } else if (filter.sort === 'recent') {
    out.sort((a, b) => b.createdAt - a.createdAt || a.roundIdx - b.roundIdx || a.stepIdx - b.stepIdx);
  } else {
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
  }
  return out;
}

export function filterBlunders(items: BlunderEntry[], filter: BlunderFilter): BlunderEntry[] {
  const out = items.filter((b) => {
    if (filter.mode !== 'all' && b.mode !== filter.mode) return false;
    if (filter.onlyMyNicknames && filter.nicknames.length > 0) {
      if (!matchesUserNickname(b.seatName, filter.nicknames, b.platform)) return false;
    }
    if (filter.severity === 'major' && b.severity !== 'major' && b.severity !== 'critical') {
      return false;
    }
    if (filter.severity === 'consensus' && b.consensusModels.length < 2) {
      return false;
    }
    return true;
  });

  if (filter.sort === 'loss') {
    out.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.normLoss - a.normLoss);
  } else {
    out.sort((a, b) => b.createdAt - a.createdAt || a.roundIdx - b.roundIdx || a.stepIdx - b.stepIdx);
  }
  return out;
}

export function collectKnownSeatNames(records: StoredReviewRecord[]): string[] {
  const counts = new Map<string, { display: string; count: number }>();
  for (const rec of records) {
    for (const s of rec.payload.seats || []) {
      const name = String(s.nickname || '').trim();
      if (!name || /^Player \d+$/i.test(name)) continue;
      const low = name.toLowerCase();
      const prev = counts.get(low);
      if (prev) prev.count += 1;
      else counts.set(low, { display: name, count: 1 });
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .map((x) => x.display);
}
