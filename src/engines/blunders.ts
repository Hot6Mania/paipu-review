import { sortMjaiTiles } from './boardEdit.ts';
import type { EngineKind, GameMode, ReviewDecision, SeverityLevel } from './types.ts';
import type { StoredReviewRecord } from '../storage/reviewLibrary.ts';
import { matchesUserNickname } from '../storage/userProfile.ts';

export interface BlunderEntry {
  key: string;
  reviewId: string;
  paipuId: string;
  sourceName: string;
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

function decisionNormLoss(dec: ReviewDecision, mode: GameMode, isProb: boolean): number {
  if (typeof dec.norm_loss === 'number' && Number.isFinite(dec.norm_loss)) {
    return dec.norm_loss;
  }
  const ev = Math.max(0, Number(dec.ev_loss || 0));
  if (isProb) return ev * 0.00063;
  return ev / (mode === '3p' ? 2.0 : 5 / 3);
}

export function extractBlundersFromRecords(records: StoredReviewRecord[]): BlunderEntry[] {
  // Group identical moments across models so multi-model reviews deduplicate cleanly
  // and record consensus models.
  const grouped = new Map<string, BlunderEntry>();

  for (const rec of records) {
    const rev = rec.payload;
    if (!rev || !Array.isArray(rev.rounds)) continue;
    const isProb = rev.metric_type === 'prob' || rev.engine === 'miai';

    for (let rIdx = 0; rIdx < rev.rounds.length; rIdx++) {
      const rnd = rev.rounds[rIdx];
      const decs = rnd.decisions || [];
      for (const dec of decs) {
        if (!isBlunderSeverity(dec.severity)) continue;
        const seat = Number(dec.seat ?? 0);
        const seatName = rev.seats?.[seat]?.nickname || `Player ${seat + 1}`;
        const key = `${rev.paipu_id}:${rIdx}:${dec.step_idx}:${seat}`;
        const normLoss = decisionNormLoss(dec, rev.mode, isProb);

        const existing = grouped.get(key);
        if (existing) {
          if (!existing.consensusModels.includes(rev.model_version)) {
            existing.consensusModels.push(rev.model_version);
          }
          // Prefer higher severity or higher normalized loss as representative entry
          if (
            SEV_RANK[dec.severity] > SEV_RANK[existing.severity] ||
            (SEV_RANK[dec.severity] === SEV_RANK[existing.severity] && normLoss > existing.normLoss)
          ) {
            existing.reviewId = rec.id;
            existing.engine = rev.engine;
            existing.modelVersion = rev.model_version;
            existing.severity = dec.severity;
            existing.evLoss = dec.ev_loss;
            existing.normLoss = normLoss;
            existing.prob = dec.prob;
            existing.bestProb = dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0;
            existing.best = dec.best;
            existing.ledToDealIn = Boolean(dec.led_to_deal_in || existing.ledToDealIn);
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
          severity: dec.severity,
          evLoss: dec.ev_loss,
          normLoss,
          prob: dec.prob,
          bestProb: dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0,
          ledToDealIn: Boolean(dec.led_to_deal_in),
          hand: sortMjaiTiles(mainHand),
          drawn,
          dora: Array.isArray(dec.context?.dora) ? dec.context!.dora : [],
          consensusModels: [rev.model_version],
          createdAt: rec.created_at,
        });
      }
    }
  }

  return Array.from(grouped.values());
}

export function filterBlunders(items: BlunderEntry[], filter: BlunderFilter): BlunderEntry[] {
  const out = items.filter((b) => {
    if (filter.mode !== 'all' && b.mode !== filter.mode) return false;
    if (filter.onlyMyNicknames && filter.nicknames.length > 0) {
      if (!matchesUserNickname(b.seatName, filter.nicknames)) return false;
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
