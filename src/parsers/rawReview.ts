/**
 * Builds a zero-inference `ReviewResultV1` wrapper around a `ParsedPaipu`
 * so users can immediately inspect raw match replays in the full Review Viewer
 * and launch AI review directly from inside the viewer.
 */

import type { ReviewResultV1 } from '../engines/types.ts';
import type { ParsedPaipu } from './mjai.ts';

export const RAW_PAIPU_MODEL_VERSION = 'raw-paipu';

export function isRawPaipuReview(
  rev: Pick<ReviewResultV1, 'model_version' | 'is_raw_paipu'> | null | undefined,
): boolean {
  if (!rev) return false;
  return Boolean(rev.is_raw_paipu || rev.model_version === RAW_PAIPU_MODEL_VERSION);
}

export function buildRawPaipuReview(paipu: ParsedPaipu): ReviewResultV1 {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    schema_version: 1,
    metric_type: 'prob',
    paipu_id: paipu.paipu_id,
    source_name: paipu.source_name,
    paipu_url: paipu.paipu_url,
    rule_disp: paipu.rule_disp,
    title_disp: paipu.title_disp,
    mode: paipu.mode,
    room_code: 0,
    round_type: paipu.round_type,
    start_at: nowSec,
    engine: 'prism',
    model_version: RAW_PAIPU_MODEL_VERSION,
    is_raw_paipu: true,
    created_at: Date.now(),
    seats: paipu.seats.map((s) => ({ ...s })),
    rounds: paipu.rounds.map((r) => ({
      ...r,
      events: r.events.map((e) => ({ ...e })),
      decisions: [],
    })),
  };
}
