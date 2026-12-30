export type GameMode = '4p' | '3p';
export type EngineKind = 'prism' | 'miai' | 'pxr' | 'custom';
export type MetricType = 'ev' | 'prob';
export type SeverityLevel = 'match' | 'minor' | 'bad' | 'major' | 'critical';

export interface MjaiEvent {
  type: string;
  actor?: number;
  target?: number;
  pai?: string;
  consumed?: string[];
  tsumogiri?: boolean;
  bakaze?: string;
  kyoku?: number;
  honba?: number;
  kyotaku?: number;
  oya?: number;
  scores?: number[];
  tehais?: string[][];
  dora_marker?: string;
  deltas?: number[];
  ura_markers?: string[];
  reason?: string;
  names?: string[];
  pao?: number;
  [key: string]: unknown;
}

export interface ReviewSeatMeta {
  seat_id: number;
  tenhou_seat?: number;
  orig_seat?: number;
  user_id?: string;
  nickname: string;
  dan?: string;
}

export interface ReviewCandidate {
  action: string;
  ev: number;
  loss: number;
  prob: number;
  tsumogiri?: boolean;
  deal_in?: number;
  danger_points?: number;
  value_pt?: number;
  logit_gap?: number;
  pt_loss?: number;
  outcome?: number[];
  /** Miai win outcome probabilities in 1/10000 units: [riichi(6), dama(6), call(6)] for 1000..18000 */
  outcome18?: number[];
}

export interface DecisionContext {
  hand: string[];
  drawn?: string | null;
  melds: unknown[];
  dora: string[];
  scores: number[];
  riichi_seats: number[];
  remaining: number;
}

export interface ReviewDecision {
  step_idx: number;
  turn: number;
  seat: number;
  category: string;
  actual: string;
  best: string;
  best_ev: number;
  actual_ev: number;
  ev_loss: number;
  prob: number;
  best_prob?: number;
  actual_rank: number;
  severity?: SeverityLevel;
  logit_gap?: number;
  norm_loss?: number;
  pt_loss?: number;
  value_pt?: number;
  temperature?: number;
  shanten?: number;
  facing_riichi: boolean;
  is_oya: boolean;
  is_all_last: boolean;
  led_to_deal_in: boolean;
  actual_tsumogiri?: boolean;
  best_tsumogiri?: boolean;
  trigger_event_idx?: number;
  trigger_pai?: string;
  trigger_actor?: number;
  tenpai?: number[];
  deal_in?: number;
  danger_points?: number;
  hand_deal_in?: Record<string, number>;
  hand_danger_points?: Record<string, number>;
  /** Miai per-hand-tile deal-in histograms in 1/10000 units: tile -> [oppTurnOrder][6 tiers 1000..18000] */
  miai_defense?: Record<string, number[][]>;
  candidates: ReviewCandidate[];
  context?: DecisionContext;
}

export interface ReviewRound {
  round_idx: number;
  round_no: number;
  honba: number;
  kyotaku: number;
  oya: number;
  scores: number[];
  dora_markers: string[];
  outcome: unknown[];
  events: MjaiEvent[];
  decisions: ReviewDecision[];
  /**
   * Optional raw event index from which AI review decisions should be graded.
   * Events before this index are still replayed to establish board context,
   * preventing synthetic pre-edit prefix turns from polluting blunder statistics.
   */
  review_start_step?: number;
}

export interface SeatSummaryStats {
  seat_id: number;
  nickname: string;
  decisions: number;
  exact_matches: number;
  top2_matches: number;
  top3_matches: number;
  match_rate: number | null;
  top2_rate: number | null;
  top3_rate: number | null;
  bad_moves: number;
  major_blunders: number;
  critical_blunders: number;
  bad_move_rate: number | null;
  major_blunder_rate: number | null;
  critical_blunder_rate: number | null;
  avg_ev_loss: number | null;
  avg_norm_loss: number | null;
  max_ev_loss: number;
  rating: number | null;
  grade: string | null;
  grade_index: number | null;
}

export interface ReviewResultV1 {
  schema_version: 1;
  metric_type: MetricType;
  paipu_id: string;
  mode: GameMode;
  room_code: number;
  round_type: number; // 1 = single (1-round), 2 = east-only, 3 = south (hanchan)
  start_at: number;
  model_version: string;
  engine: EngineKind;
  /** True when opened directly as a raw paipu replay without AI analysis. */
  is_raw_paipu?: boolean;
  backend_used?: string;
  seats: ReviewSeatMeta[];
  rounds: ReviewRound[];
  seat_summaries?: Record<number, SeatSummaryStats>;
  rule_notes?: Array<Record<string, unknown>>;
  source_name?: string;
  paipu_url?: string;
  rule_disp?: string;
  title_disp?: string;
  created_at?: number;
  game_time_ms?: number;
}

export interface StoredModelMeta {
  id: string;
  engine: EngineKind;
  mode: GameMode;
  label: string;
  version: string;
  architecture?: string;
  encoding?: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  uploadedAt: number;
  /** For Miai: supported bot IDs (e.g. ['B','A','C'] or ['H']) */
  bots?: string[];
  /** For Prism: model.json content */
  modelJson?: Record<string, unknown>;
  /** For Prism: policy.json content */
  policyJson?: Record<string, unknown>;
  /** For Custom ONNX (`paipu-onnx-v1`): optional author, description, temperature & auto-assigned color */
  author?: string;
  description?: string;
  temperature?: number;
  customColor?: string;
}

export interface ReviewProgress {
  stage: 'loading_model' | 'parsing' | 'analyzing' | 'finalizing';
  completed: number;
  total: number;
  detail?: string;
}

export interface WhatIfRequest {
  events: MjaiEvent[];
  seat: number;
  step_idx: number;
  model_version: string;
  mode: GameMode;
  round_type: number;
  edits?: Record<string, unknown>;
  old_tile?: string;
  new_tile?: string;
}

export interface WhatIfResponse {
  ok: true;
  model_version: string;
  metric_type: MetricType;
  elapsed_ms: number;
  best: string;
  swapped_hand: string[];
  drawn: string | null;
  dora: string[];
  scores: number[];
  honba: number;
  kyotaku: number;
  rivers: Array<Array<{ tile: string; called: boolean; tsumogiri: boolean }>>;
  melds: Array<
    Array<{ type: string; tiles: string[]; called: string; consumed: string[]; added?: string }>
  >;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  candidates: ReviewCandidate[];
  tenpai?: number[];
  hand_deal_in?: Record<string, number>;
  hand_danger_points?: Record<string, number>;
  miai_defense?: Record<string, number[][]>;
  value_pt?: number;
  temperature?: number;
}
