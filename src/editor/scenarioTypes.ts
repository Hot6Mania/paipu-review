/**
 * Core data structures & factory presets for the Snapshot-First
 * Scenario Studio ('국면 제작기').
 */

import type { GameMode, MjaiEvent } from '../engines/types.ts';

export type MeldType = 'chi' | 'pon' | 'daiminkan' | 'ankan' | 'kakan';
export type TurnKind = 'self_tsumo' | 'self_after_call' | 'opp_discard';
export type OpponentHandMode = 'smart' | 'random';
export type WindCode = 'E' | 'S' | 'W' | 'N';

export interface ScenarioRiverTile {
  id: string;
  tile: string;
  tsumogiri: boolean;
  riichi: boolean;
  /** True when recognized from photo as uncertain/unreadable (`tile === '?'`) and auto-sampled on synthesis */
  unknown?: boolean;
  /** Linked meld ID on another seat if this discard was called */
  calledByMeldId?: string | null;
  /** Seat index that called this discard */
  calledBySeat?: number | null;
}

export interface ScenarioMeld {
  id: string;
  type: MeldType;
  /** All tiles belonging to this meld (3 for chi/pon, 4 for kan) */
  tiles: string[];
  /** The tile called from opponent (empty/undefined for ankan) */
  called?: string;
  /** Tiles consumed from caller's hand */
  consumed: string[];
  /** Opponent seat who discarded `called` (undefined for ankan) */
  fromSeat?: number;
  /** Linked river tile ID on `fromSeat`'s river */
  riverTileId?: string;
  /** Added 4th tile for kakan */
  addedTile?: string;
}

export interface ScenarioSeatState {
  seat: number;
  name: string;
  score: number;
  /** Concealed tiles (excludes drawnTile for hero on self_tsumo) */
  hand: string[];
  /**
   * True when the user explicitly edited/pinned this opponent's concealed hand.
   * False for auto-synthesized or imported-paipu opponent hands (auto-evicted on conflict).
   */
  handPinned: boolean;
  river: ScenarioRiverTile[];
  melds: ScenarioMeld[];
  riichi: boolean;
  doubleRiichi: boolean;
  ippatsu: boolean;
  /** 3P North (Kita) count */
  kitaCount: number;
}

export interface ScenarioTurnState {
  kind: TurnKind;
  /** Hero's drawn tile when kind === 'self_tsumo' */
  drawnTile: string | null;
  /** Opponent seat whose last river tile is being reacted to when kind === 'opp_discard' */
  triggerSeat: number | null;
}

export interface ScenarioSnapshot {
  mode: GameMode;
  roundType: 1 | 2 | 3; // 1 = single, 2 = east-only, 3 = hanchan
  akaEnabled: boolean;
  bakaze: WindCode;
  kyoku: number; // 1..4 (4p) or 1..3 (3p)
  honba: number;
  kyotaku: number;
  oya: number; // 0..pnum-1
  doraIndicators: string[]; // 1..5
  heroSeat: number; // 0..pnum-1
  turn: ScenarioTurnState;
  seats: ScenarioSeatState[];
  opponentHandMode: OpponentHandMode;
  sourceLabel?: string;
}

export interface ScenarioValidationIssue {
  id: string;
  severity: 'error' | 'warning';
  code:
    | 'tile_overflow'
    | 'aka_overflow'
    | 'invalid_3p_tile'
    | 'hero_hand_count'
    | 'opp_hand_count'
    | 'drawn_tile_missing'
    | 'trigger_discard_missing'
    | 'dora_missing'
    | 'dora_kan_mismatch'
    | 'riichi_open_meld'
    | 'riichi_no_declare_tile'
    | 'river_turn_mismatch'
    | 'meld_invalid'
    | 'meld_link_broken'
    | 'wall_negative'
    | 'kyotaku_low';
  message: string;
  focusTab: 'hand' | 'river' | 'meld' | 'round';
  focusSeat?: number;
  autoFixable?: boolean;
}

export interface ScenarioValidationResult {
  ok: boolean;
  issues: ScenarioValidationIssue[];
  /** Remaining available copies (0..4, 0..1 for red fives) per physical MJAI tile code */
  remainingByTile: Record<string, number>;
  /** Estimated live wall tiles remaining at this exact snapshot */
  remainingWall: number;
  /** Total kans across all seats */
  totalKans: number;
  /** Whether river turn-order simulation succeeded */
  timelineValid: boolean;
  /** If river balance failed, which seat ran short first */
  shortSeat?: number;
}

export interface ScenarioSynthesizeOptions {
  /** Override opponent hand filling strategy */
  opponentHandMode?: OpponentHandMode;
  /** Optional deterministic seed for tests */
  seed?: number;
  /** Append a trailing ryukyoku + end_kyoku for MJAI file export */
  appendRyukyokuTail?: boolean;
  /**
   * Optional original MJAI round prefix from which this snapshot was imported.
   * When rivers/melds still match, synthesis preserves the exact real haipai & tsumo
   * order and only minimally patches modified final hand/dora/score tiles.
   */
  sourceEvents?: MjaiEvent[];
}

export interface ScenarioSynthesizeResult {
  events: MjaiEvent[];
  /** Prefix length (1-based count of events) for What-If evaluation */
  stepIdx: number;
  remainingWall: number;
  deadWallCount: number;
  synthesizedHands: string[][];
}

export interface SavedScenarioPreset {
  id: string;
  title: string;
  savedAt: number;
  mode: GameMode;
  snapshot: ScenarioSnapshot;
  summary?: string;
  rawBytes?: number;
  compressedBytes?: number;
}

let _uidSeq = 1;
export function nextScenarioId(prefix = 'sc'): string {
  return `${prefix}_${Date.now().toString(36)}_${(_uidSeq++).toString(36)}`;
}

export function pnumForMode(mode: GameMode): 3 | 4 {
  return mode === '3p' ? 3 : 4;
}

export function defaultStartScore(mode: GameMode): number {
  return mode === '3p' ? 35000 : 25000;
}

export function seatWindIndex(seat: number, oya: number, pnum: 3 | 4): number {
  return (seat - oya + pnum * 4) % pnum;
}

export function seatWindChar(seat: number, oya: number, pnum: 3 | 4): string {
  const winds4 = ['동', '남', '서', '북'];
  const winds3 = ['동', '남', '서'];
  const idx = seatWindIndex(seat, oya, pnum);
  return pnum === 3 ? winds3[idx] : winds4[idx];
}

export function seatWindKanji(seat: number, oya: number, pnum: 3 | 4): string {
  const winds4 = ['東', '南', '西', '北'];
  const winds3 = ['東', '南', '西'];
  const idx = seatWindIndex(seat, oya, pnum);
  return pnum === 3 ? winds3[idx] : winds4[idx];
}

export function relativeSeatLabel(fromSeat: number, viewerSeat: number, pnum: 3 | 4): string {
  const diff = (fromSeat - viewerSeat + pnum) % pnum;
  if (diff === 0) return '나';
  if (pnum === 3) {
    return diff === 1 ? '하가' : '상가';
  }
  if (diff === 1) return '하가';
  if (diff === 2) return '대면';
  return '상가';
}

export function createEmptySeat(seat: number, mode: GameMode): ScenarioSeatState {
  return {
    seat,
    name: '',
    score: defaultStartScore(mode),
    hand: [],
    handPinned: false,
    river: [],
    melds: [],
    riichi: false,
    doubleRiichi: false,
    ippatsu: false,
    kitaCount: 0,
  };
}

export function createBlankScenario(mode: GameMode = '4p'): ScenarioSnapshot {
  const pnum = pnumForMode(mode);
  const seats = Array.from({ length: pnum }, (_, s) => createEmptySeat(s, mode));
  return {
    mode,
    roundType: 3,
    akaEnabled: true,
    bakaze: 'E',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    doraIndicators: [],
    heroSeat: 0,
    turn: {
      kind: 'self_tsumo',
      drawnTile: null,
      triggerSeat: null,
    },
    seats,
    opponentHandMode: 'random',
  };
}

export function createDefaultScenario(mode: GameMode = '4p'): ScenarioSnapshot {
  const pnum = pnumForMode(mode);
  const seats = Array.from({ length: pnum }, (_, s) => createEmptySeat(s, mode));
  if (mode === '4p') {
    seats[0].hand = ['2m', '3m', '4m', '5mr', '6m', '3p', '4p', '5p', '6p', '4s', '5s', '7s', '8s'];
    return {
      mode: '4p',
      roundType: 3,
      akaEnabled: true,
      bakaze: 'E',
      kyoku: 1,
      honba: 0,
      kyotaku: 0,
      oya: 0,
      doraIndicators: ['3p'],
      heroSeat: 0,
      turn: {
        kind: 'self_tsumo',
        drawnTile: '6s',
        triggerSeat: null,
      },
      seats,
      opponentHandMode: 'random',
    };
  }
  // 3P default
  seats[0].hand = ['1p', '2p', '3p', '4p', '5pr', '6p', '3s', '4s', '5s', '6s', '7s', '8s', 'P'];
  return {
    mode: '3p',
    roundType: 3,
    akaEnabled: true,
    bakaze: 'E',
    kyoku: 1,
    honba: 0,
    kyotaku: 0,
    oya: 0,
    doraIndicators: ['2p'],
    heroSeat: 0,
    turn: {
      kind: 'self_tsumo',
      drawnTile: 'P',
      triggerSeat: null,
    },
    seats,
    opponentHandMode: 'random',
  };
}

export function createSampleScenario(kind: 'riichi_push' | 'meld_defend' | 'sanma_kita'): ScenarioSnapshot {
  if (kind === 'sanma_kita') {
    const snap = createDefaultScenario('3p');
    snap.bakaze = 'S';
    snap.kyoku = 2;
    snap.oya = 1;
    snap.honba = 1;
    snap.kyotaku = 1;
    snap.heroSeat = 0;
    snap.doraIndicators = ['5sr'];
    snap.seats[0].score = 32000;
    snap.seats[1].score = 41000;
    snap.seats[2].score = 31000;
    snap.seats[0].kitaCount = 2;
    snap.seats[1].kitaCount = 1;
    snap.seats[0].hand = ['2p', '3p', '4p', '5pr', '6p', '7p', '3s', '4s', '5s', '6s', '7s', '9s', '9s'];
    snap.turn = { kind: 'self_tsumo', drawnTile: '8s', triggerSeat: null };
    snap.seats[1].riichi = true;
    const mkR = (tiles: string[], riichiIdx = -1): ScenarioRiverTile[] =>
      tiles.map((t, i) => ({
        id: nextScenarioId('rv'),
        tile: t,
        tsumogiri: riichiIdx >= 0 && i > riichiIdx,
        riichi: i === riichiIdx,
      }));
    snap.seats[1].river = mkR(['9m', 'E', 'S', '1p', '8p', '1s'], 4);
    snap.seats[2].river = mkR(['1m', 'W', 'F', '9p', '2s', '1p']);
    snap.seats[0].river = mkR(['1m', '9m', 'C', 'W', '1s']);
    snap.sourceLabel = '샘플 · 3마 리치 대항 텐파이';
    return snap;
  }

  if (kind === 'meld_defend') {
    const snap = createDefaultScenario('4p');
    snap.bakaze = 'S';
    snap.kyoku = 3;
    snap.oya = 2;
    snap.honba = 1;
    snap.kyotaku = 1;
    snap.heroSeat = 0;
    snap.doraIndicators = ['7p'];
    snap.seats[0].score = 29400;
    snap.seats[1].score = 34200;
    snap.seats[2].score = 21600;
    snap.seats[3].score = 13800;
    snap.seats[0].hand = ['2m', '3m', '4m', '6m', '7m', '8m', '3p', '4p', '5pr', '6p', '4s', '5s', '6s'];
    snap.turn = { kind: 'self_tsumo', drawnTile: '8p', triggerSeat: null };

    const calledTileId = nextScenarioId('rv');
    const ponId = nextScenarioId('ml');
    snap.seats[1].melds = [
      {
        id: ponId,
        type: 'pon',
        tiles: ['P', 'P', 'P'],
        called: 'P',
        consumed: ['P', 'P'],
        fromSeat: 3,
        riverTileId: calledTileId,
      },
    ];
    snap.seats[2].riichi = true;

    const mk = (t: string, opts?: Partial<ScenarioRiverTile>): ScenarioRiverTile => ({
      id: nextScenarioId('rv'),
      tile: t,
      tsumogiri: false,
      riichi: false,
      ...opts,
    });
    // Oya is seat 2: 2 -> 3(P called by 1) -> 1 -> 2 -> 3 -> 0 -> 1 -> 2(riichi) -> 3 -> 0 -> 1 -> 2(tsumogiri) -> 3 -> [hero 0 turn]
    snap.seats[2].river = [
      mk('1m'),
      mk('9s'),
      mk('E', { riichi: true }),
      mk('1s', { tsumogiri: true }),
      mk('9m', { tsumogiri: true }),
    ];
    snap.seats[3].river = [
      mk('P', { id: calledTileId, calledByMeldId: ponId, calledBySeat: 1 }),
      mk('N'),
      mk('9p'),
      mk('1p'),
      mk('7s'),
    ];
    snap.seats[0].river = [mk('W'), mk('9m'), mk('1s')];
    snap.seats[1].river = [mk('F'), mk('S'), mk('1m'), mk('9p')];
    snap.sourceLabel = '샘플 · 오야 리치 + 하가 퐁 공수 판단';
    return snap;
  }

  // riichi_push (default rich 4P mid-game)
  const snap = createDefaultScenario('4p');
  snap.bakaze = 'E';
  snap.kyoku = 3;
  snap.oya = 2;
  snap.honba = 0;
  snap.kyotaku = 1;
  snap.heroSeat = 0;
  snap.doraIndicators = ['4p'];
  snap.seats[0].score = 26500;
  snap.seats[1].score = 23000;
  snap.seats[2].score = 31500;
  snap.seats[3].score = 18000;
  snap.seats[0].hand = ['2m', '3m', '4m', '5mr', '6m', '7m', '3p', '4p', '5p', '6p', '5sr', '6s', '7s'];
  snap.turn = { kind: 'self_tsumo', drawnTile: '8p', triggerSeat: null };
  snap.seats[3].riichi = true;
  const mkR = (tiles: string[], riichiIdx = -1): ScenarioRiverTile[] =>
    tiles.map((t, i) => ({
      id: nextScenarioId('rv'),
      tile: t,
      tsumogiri: riichiIdx >= 0 && i > riichiIdx,
      riichi: i === riichiIdx,
    }));
  // Oya=2: 2(6), 3(6), 0(5), 1(5) -> next is heroSeat=0!
  snap.seats[2].river = mkR(['9m', 'W', '1s', 'N', '9p', '2s']);
  snap.seats[3].river = mkR(['1m', 'E', 'C', '9s', '7m', '1p'], 4);
  snap.seats[0].river = mkR(['N', '1m', 'F', '9s', '1p']);
  snap.seats[1].river = mkR(['S', 'P', '9m', '1s', '8m']);
  snap.sourceLabel = '샘플 · 상가 리치 대항 1샹텐';
  return snap;
}
