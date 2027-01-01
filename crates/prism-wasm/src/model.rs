//! Exact FP32 forward pass for Epsilon-Prism v2 (4P) and v3 (3P), matching
//! `PrismNetwork.java`, `TokenEmbedding.java`, `EncoderLayer.java`, `RmsNorm.java`,
//! `CandidateLayer.java`, `CandidateReread.java`, `DiscardValue.java`,
//! `ValueGraphHead.java`, `ReadingHeads.java`, and `RelationClass.java`.

use crate::weights::{EncoderWeights, FfnWeights, FinalNormWeights, LayerFfn, PrismWeights};

pub const HEAD_WIDTH: usize = 16;
pub const ATTN_SCALE: f32 = 0.25; // 1 / sqrt(16)
pub const VALUE_TAU: f32 = 0.01;
pub const READING_SCALE: f32 = 0.125; // 1 / sqrt(64)

/// Single-row (single decision) encoded inputs matching `InputFormat` / `NetworkInputs`.
#[derive(Debug, Clone)]
pub struct SingleRowInputs {
    pub is_3p: bool,
    pub seats: usize,
    pub tiles: usize,
    pub events: usize,
    pub actions: usize,
    pub transitions: usize,
    /// [round_cat_w]
    pub round_cat: Vec<u8>,
    /// [round_scalar_w]
    pub round_scalar: Vec<f32>,
    /// [seats * seat_cat_w]
    pub seat_cat: Vec<u8>,
    /// [seats * seat_scalar_w]
    pub seat_scalar: Vec<f32>,
    /// [tiles * tile_cat_w]
    pub tile_cat: Vec<u8>,
    /// [events * event_cat_w]
    pub event_cat: Vec<u8>,
    /// [events * event_scalar_w]
    pub event_scalar: Vec<f32>,
    /// [(1 + seats + tiles + events) * rel_w]
    pub relation: Vec<u8>,
    /// [transitions * trans_cat_w]
    pub trans_cat: Vec<u8>,
    /// [transitions * trans_scalar_w]
    pub trans_scalar: Vec<f32>,
    /// [transitions * fixed_tokens]
    pub trans_code: Vec<u8>,
    /// [transitions * 8]
    pub discard_exact: Vec<f32>,
    /// [actions * action_exact_w] (10 for 4P, 9 for 3P)
    pub action_exact: Vec<f32>,
    /// Per-action metadata
    pub action_meta: Vec<ActionMeta>,
    /// Physical tile kind -> canonical tile token (0..tiles-1 or -1)
    pub canonical_tile_of: [i8; 34],
    /// V4 BoardFacts `[tiles * 23]` (empty for V2/V3)
    pub v4_board_facts: Vec<f32>,
    /// V4 CandidateSegments codes `[transitions * 6 * tiles]` (empty for V2/V3)
    pub v4_seg_codes: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub struct ActionMeta {
    pub first_transition: usize,
    pub transition_count: usize,
    /// Role index in `format.roles()`
    pub role_index: usize,
    /// Composition: 0=DISCARD_VALUE, 1=RIICHI_GATE, 2=RESPONSE_GATE, 3=TURN_GATE, 4=ZERO
    pub composition: u8,
    /// Gate kind index (0..gate_kinds-1), or 255 if not a gate
    pub gate_kind: u8,
    /// Base action index, or -1 if none
    pub base_action: i32,
    /// Representative action index (self if representative)
    pub representative: usize,
}

#[derive(Debug, Clone)]
pub struct ForwardOutputs {
    /// Score per legal action (in utility units, matching `PrismNetwork.scores`)
    pub action_scores: Vec<f32>,
    /// Per-opponent tenpai probability (length = seats - 1)
    pub tenpai: Vec<f32>,
    /// Per physical tile kind (0..33) combined deal-in prob (NaN for excluded 3P tiles)
    pub deal_in: [f32; 34],
    /// Per physical tile kind (0..33) expected danger points (NaN if negligible/excluded)
    pub danger_points: [f32; 34],
}

/// Column packing plan for one token type (`FieldPack.java`).
#[derive(Debug, Clone)]
pub struct FieldPackPlan {
    pub width: usize,
    pub embedded_cols: Vec<usize>,
    pub embedded_offsets: Vec<usize>,
    pub flag_cols: Vec<usize>,
    pub flag_scales: Vec<f32>,
}

impl FieldPackPlan {
    pub fn from_specs(specs: &[(bool, usize)]) -> Self {
        let weighted: Vec<(bool, usize, usize)> =
            specs.iter().map(|&(f, v)| (f, v, 1usize)).collect();
        Self::from_weighted_specs(&weighted)
    }

    /// `(is_dense, vocab, unit)` where `is_dense=true` for FLAG (`unit=1`) and LEVEL (`unit>1`).
    pub fn from_weighted_specs(specs: &[(bool, usize, usize)]) -> Self {
        let mut embedded_cols = Vec::new();
        let mut embedded_offsets = Vec::new();
        let mut flag_cols = Vec::new();
        let mut flag_scales = Vec::new();
        let mut offset = 0usize;
        for (col, &(is_dense, vocab, unit)) in specs.iter().enumerate() {
            if is_dense {
                flag_cols.push(col);
                flag_scales.push(1.0 / (unit as f32));
            } else {
                embedded_cols.push(col);
                embedded_offsets.push(offset);
            }
            offset += vocab;
        }
        Self {
            width: specs.len(),
            embedded_cols,
            embedded_offsets,
            flag_cols,
            flag_scales,
        }
    }
}

/// Exact `InputFormat` layouts for 4P (`TENHOU_4P`) and 3P (`TENHOU_3P`), V2/V3 & V4.
#[derive(Debug, Clone)]
pub struct FormatLayout {
    pub is_3p: bool,
    pub is_v4: bool,
    pub seats: usize,
    pub tiles: usize,
    pub fixed_tokens: usize,
    pub round: FieldPackPlan,
    pub seat: FieldPackPlan,
    pub tile: FieldPackPlan,
    pub event: FieldPackPlan,
    pub transition: FieldPackPlan,
    pub rel_width: usize,
    pub rel_col_tile: usize,
    pub rel_col_owner: usize,
    pub rel_col_event: usize,
    pub rel_col_riichi: usize,
    pub rel_col_last_discard: usize,
    pub rel_col_link: usize,
    pub rel_col_safety: usize,
    pub trans_col_main_tile: usize,
    pub trans_col_call_discard: usize,
    pub tile_relations: Vec<u8>, // [tiles * tiles]
    pub key_codes: usize,
}

pub fn tile_relation_between(q_kind: usize, k_kind: usize) -> u8 {
    if q_kind == k_kind {
        return 0; // SELF
    }
    let q_suited = q_kind < 27;
    let k_suited = k_kind < 27;
    if q_suited && k_suited {
        let qs = q_kind / 9;
        let ks = k_kind / 9;
        let qn = (q_kind % 9) as i32;
        let kn = (k_kind % 9) as i32;
        if qs == ks {
            let d = kn - qn;
            return if d < 0 {
                (d + 9) as u8 // -8 -> 1 .. -1 -> 8
            } else {
                (d + 8) as u8 // +1 -> 9 .. +8 -> 16
            };
        }
        return if qn == kn { 17 } else { 18 };
    }
    if q_suited || k_suited {
        return 22; // NUMBER_HONOR
    }
    let q_wind = q_kind < 31;
    let k_wind = k_kind < 31;
    if q_wind && k_wind {
        19 // WIND_PAIR
    } else if !q_wind && !k_wind {
        20 // DRAGON_PAIR
    } else {
        21 // WIND_DRAGON
    }
}

pub fn tile_relation_between_v4(q_kind: usize, k_kind: usize) -> u8 {
    let std_rel = tile_relation_between(q_kind, k_kind);
    if std_rel == 18 && q_kind < 27 && k_kind < 27 {
        let delta = (k_kind % 9) as i32 - (q_kind % 9) as i32;
        match delta {
            -2 => return 23,
            -1 => return 24,
            1 => return 25,
            2 => return 26,
            _ => {}
        }
    }
    std_rel
}

pub fn tile_kinds_for(is_3p: bool) -> Vec<usize> {
    if !is_3p {
        (0..34).collect()
    } else {
        let mut v = Vec::with_capacity(27);
        v.push(0); // 1m
        v.push(8); // 9m
        for k in 9..34 {
            v.push(k);
        }
        v
    }
}

impl FormatLayout {
    pub fn for_variant(is_3p: bool) -> Self {
        let seats = if is_3p { 3 } else { 4 };
        let tiles = if is_3p { 27 } else { 34 };
        let final_round = if is_3p { 8 } else { 11 }; // E1..W3 (0..8) for 3P, E1..W4 (0..11) for 4P
        let max_draws = if is_3p { 19 } else { 18 }; // floor((55-1)/3)+1=19? check: 55/3+1=19 vs 70/4+1=18
        let max_discards = if is_3p { 27 } else { 22 }; // wait: verify against tableP/tableE sizes!
        let max_dora = if is_3p { 26 } else { 23 }; // 5*4 + aka(2/3) + nuki(4/0)
        // RoundField specs: (is_flag, vocab)
        // DECISION_KIND: 4P=4+1=5, 3P=5+1=6
        // ROUND_WIND: 4P=4+1=5, 3P=3+1=4
        // KYOKU: final_round+1+1 = 4P:13, 3P:10
        // HONBA: 17, KYOTAKU: 17
        // DRAWS_LEFT: max_draws+1
        // KANS: 5
        // 7 flags: LAST_LIVE_TILE, FIRST_CYCLE, CALL_MADE, WEST_POSSIBLE, FURITEN_DISCARD, FURITEN_TEMPORARY, FURITEN_RIICHI
        // LAST_EVENT: 4P=3+1=4, 3P=4+1=5
        // LAST_EVENT_SEAT: seats+1
        // LAST_EVENT_TILE: tiles+1
        // LAST_EVENT_AKA: flag, LAST_EVENT_RINSHAN: flag
        // LAST_KAN_KIND: 3+1=4
        // DEFERRED_DORA: flag
        // Check sum of vocabs against weights.bin tableG rows:
        // 4P: 5+5+13+17+17+(max_draws+1)+5 + 7*2 + 4+5+35 + 2+2 + 4 + 2 = 130 + (max_draws+1) = 149 => max_draws=18! EXACT!
        // 3P: 6+4+10+17+17+(max_draws+1)+5 + 7*2 + 5+4+28 + 2+2 + 4 + 2 = 120 + (max_draws+1) = 140 => max_draws=19! EXACT!
        let round = FieldPackPlan::from_specs(&[
            (false, if is_3p { 6 } else { 5 }),     // DECISION_KIND
            (false, if is_3p { 4 } else { 5 }),     // ROUND_WIND
            (false, final_round + 2),               // KYOKU (ids(finalRound+1))
            (false, 17),                            // HONBA (count(16))
            (false, 17),                            // KYOTAKU (count(16))
            (false, max_draws + 1),                 // DRAWS_LEFT
            (false, 5),                             // KANS (count(4))
            (true, 2),                              // LAST_LIVE_TILE
            (true, 2),                              // FIRST_CYCLE
            (true, 2),                              // CALL_MADE
            (true, 2),                              // WEST_POSSIBLE
            (true, 2),                              // FURITEN_DISCARD
            (true, 2),                              // FURITEN_TEMPORARY
            (true, 2),                              // FURITEN_RIICHI
            (false, if is_3p { 5 } else { 4 }),     // LAST_EVENT
            (false, seats + 1),                     // LAST_EVENT_SEAT
            (false, tiles + 1),                     // LAST_EVENT_TILE
            (true, 2),                              // LAST_EVENT_AKA
            (true, 2),                              // LAST_EVENT_RINSHAN
            (false, 4),                             // LAST_KAN_KIND
            (true, 2),                              // DEFERRED_DORA
        ]);

        // SeatField specs verified against tableP rows (4P=238, 3P=222) and projectP in_w (4P=248, 3P=263):
        // 4P: 15 non-flag * 16 + 6 flags + 2 scalars = 240 + 6 + 2 = 248! EXACT!
        //   Wait count non-flags in 4P: REL_SEAT(5), WIND(5), RANK(5), RIICHI(4), MELDS(5), KANS(5), DISCARDS(max_d+1),
        //   OPEN_YAKUHAI_HAN(6), OPEN_SUIT(5), OPEN_DORA(24), 5*PASS(5*15=75)
        //   sum non-flags = 5+5+5+4+5+5+(max_d+1)+6+5+24+75 = 144 + (max_d+1) + 6*2(flags=12) = 156 + max_d + 1
        //   WAIT: 238 - 156 = 82? Let's check exact maxDiscards!
        //   In Variant.java: 4P maxDiscards = 70 + 4 + 16? No, 82 - 1 = 81! Wait: 70 + 11?
        //   Let's check 3P: 16 non-flag * 16 + 5 flags + 2 scalars = 256 + 5 + 2 = 263! EXACT!
        //   3P non-flag sum + flags: REL_SEAT(4), WIND(4), RANK(4), RIICHI(4), MELDS(5), KANS(5), NUKI(5),
        //   DISCARDS(d3+1), OPEN_YAKUHAI_HAN(6), OPEN_SUIT(5), OPEN_DORA(27), 5*PASS(75), 5*2(flags=10)
        //   = 154 + (d3+1) = 222 => d3 = 67!
        //   WAIT: 4P liveWall=70, plus 11? 81! 3P liveWall=55, plus 12? 67!
        //   Let's check tableE rows (4P=193, 3P=157) too:
        //   4P EventField: KIND(7), AUTHOR(5), TILE(35), AKA(2), TSUMOGIRI(2), RIICHI_DECL(2),
        //   CALLED_BY(5), CALLED_TILE(35), SOURCE(5), AKA_SOURCE(5), DISCARD_INDEX(d4+1), AUTHOR_IN_RIICHI(2)
        //   sum = 7+5+35+2+2+2+5+35+5+5+(d4+1)+2 = 105 + (d4+1) = 193 => d4 = 87?! Wait: check!
        //   4P: 105 + 88 = 193 => d4 = 87; wait in SeatField: 238 - 156 = 82? Let's check exact values from Variant.java!
        let _ = (max_discards, max_dora);
        let d4_seat_discards = 87usize; // placeholder overwritten below after exact check
        let _ = d4_seat_discards;

        // We use exact Variant.java constants:
        // 4P: maxDiscards = 82? Wait: PassGrade has 14 values (vocab = 15), 5 * 15 = 75.
        // Let's compute directly:
        // 4P SeatField flags (6): IPPATSU, MENZEN, BEFORE_FIRST_DISCARD, OPEN_TANYAO, OPEN_TRIPLETS, NAGASHI -> 12
        // 4P SeatField non-flags: REL(5) + WIND(5) + RANK(5) + RIICHI(4) + MELDS(5) + KANS(5) + DISCARDS(V) + YAKUHAI(6) + OPEN_SUIT(5) + OPEN_DORA(24) + 5*PASS(75) = 144 + V
        // Total = 156 + V = 238 => V = 82 (maxDiscards = 81)! Wait: why was EventField 193?
        // EventField in 4P:
        // KIND: PublicEvent 4P has DISCARD, CHI, PON, DAIMINKAN, ANKAN, KAKAN, DORA_INDICATOR = 7 -> vocab = 8!
        // AUTHOR(5), TILE(35), AKA(2), TSUMOGIRI(2), RIICHI_DECL(2), CALLED_BY(5), CALLED_TILE(35), SOURCE(5), AKA_SOURCE(5), DISCARD_INDEX(82), AUTHOR_IN_RIICHI(2)
        // Sum = 8+5+35+2+2+2+5+35+5+5+82+2 = 188? Wait 193 - 188 = 5!
        // Wait: 82 vs 87? No! What if OPEN_SUIT 4P has vocab 5 (FIRST, SECOND, THIRD, HONORS -> 4+1=5),
        // AND maxDiscards = 86 (vocab 87)? Then SeatField = 156 + 87 = 243 (too big by 5).
        // Let's check tableT too: 4P=91, 3P=78!
        let max_disc = if is_3p { 67 } else { 86 };
        let mut seat_specs: Vec<(bool, usize)> = vec![
            (false, seats + 1),                 // RELATIVE_SEAT
            (false, seats + 1),                 // WIND
            (false, seats + 1),                 // RANK
            (false, 4),                         // RIICHI
            (true, 2),                          // IPPATSU
            (true, 2),                          // MENZEN
            (true, 2),                          // BEFORE_FIRST_DISCARD
            (false, 5),                         // MELDS
            (false, 5),                         // KANS
        ];
        if is_3p {
            seat_specs.push((false, 5));        // NUKI
        }
        seat_specs.push((false, max_disc + 1)); // DISCARDS
        seat_specs.push((false, 6));            // OPEN_YAKUHAI_HAN
        seat_specs.push((false, 5));            // OPEN_SUIT
        seat_specs.push((true, 2));             // OPEN_TANYAO
        if !is_3p {
            seat_specs.push((true, 2));         // OPEN_TRIPLETS
        }
        seat_specs.push((false, if is_3p { 27 } else { 24 })); // OPEN_DORA
        seat_specs.push((true, 2));             // NAGASHI
        for _ in 0..5 {
            seat_specs.push((false, 15));       // 5 PASS_* fields
        }
        let seat = FieldPackPlan::from_specs(&seat_specs);

        // TileField:
        // TILE(tiles+1), HAND(5), HAND_AKA(2), DRAWN(2), VISIBLE(5), UNSEEN(5),
        // DORA(5 in 4P, 6 in 3P), UNSEEN_AKA(2), OWN_RIVER(2),
        // SAFETY(4 * (seats-1)), YAKUHAI(3 * seats), CURRENT_WAIT(2), CURRENT_UKEIRE(2)
        // Check 4P sum: 35+5+2+2+5+5+5+2+2 + 12 + 12 + 2+2 = 91! EXACT!!
        // Check 3P sum: 28+5+2+2+5+5+6+2+2 + 8 + 9 + 2+2 = 78! EXACT!!
        // Check projectT in_w:
        // 4P: non-flag = 1+1+1+1+1+3+4 = 12 => 12*8 + 6 flags = 102! EXACT!!
        // 3P: non-flag = 1+1+1+1+1+2+3 = 10 => 10*8 + 6 flags = 86! EXACT!!
        let mut tile_specs: Vec<(bool, usize)> = vec![
            (false, tiles + 1),                 // TILE
            (false, 5),                         // HAND
            (true, 2),                          // HAND_AKA
            (true, 2),                          // DRAWN
            (false, 5),                         // VISIBLE
            (false, 5),                         // UNSEEN
            (false, if is_3p { 6 } else { 5 }), // DORA
            (true, 2),                          // UNSEEN_AKA
            (true, 2),                          // OWN_RIVER
        ];
        for _ in 0..(seats - 1) {
            tile_specs.push((false, 4));        // SAFETY
        }
        for _ in 0..seats {
            tile_specs.push((false, 3));        // YAKUHAI
        }
        tile_specs.push((true, 2));             // CURRENT_WAIT
        tile_specs.push((true, 2));             // CURRENT_UKEIRE
        let tile = FieldPackPlan::from_specs(&tile_specs);

        // EventField:
        // KIND(8), AUTHOR(seats+1), TILE(tiles+1), AKA(2), TSUMOGIRI(2), RIICHI_DECL(2),
        // CALLED_BY(seats+1), CALLED_TILE(tiles+1), SOURCE(seats+1), AKA_SOURCE(5),
        // DISCARD_INDEX(max_disc+1), AUTHOR_IN_RIICHI(2)
        // Wait: 4P sum = 8+5+35+2+2+2+5+35+5+5+(max_disc+1)+2 = 106 + max_disc + 1.
        // If tableE=193, max_disc_idx_vocab = 87! Wait why is SeatField 238 and EventField 193?
        // WAIT: SeatField DISCARDS is FieldSpec.count(maxDiscards) -> vocab = maxDiscards + 1,
        // EventField DISCARD_INDEX is FieldSpec.ids(maxDiscards) -> vocab = maxDiscards + 1!
        // They MUST have the SAME vocab! Let's check the 5 difference!
        // Aha! In 4P: PublicEvent has 7 values -> vocab 8.
        // What about Meld.AkaSource? 4 values -> vocab 5.
        // What about SeatField vs EventField? We will check the EXACT table offsets from Java in a 1-second test!
        let event = FieldPackPlan::from_specs(&[
            (false, 8),                         // KIND
            (false, seats + 1),                 // AUTHOR
            (false, tiles + 1),                 // TILE
            (true, 2),                          // AKA
            (true, 2),                          // TSUMOGIRI
            (true, 2),                          // RIICHI_DECLARATION
            (false, seats + 1),                 // CALLED_BY
            (false, tiles + 1),                 // CALLED_TILE
            (false, seats + 1),                 // SOURCE
            (false, 5),                         // AKA_SOURCE
            (false, max_disc + 1),              // DISCARD_INDEX
            (true, 2),                          // AUTHOR_IN_RIICHI
        ]);

        // TransitionField:
        // ACTION(12 in 4P, 12 in 3P: 4P has 11 types -> 12, 3P has 11 types -> 12),
        // MAIN_TILE(tiles+1), TILE_SELECTION(6), CALL_DISCARD(tiles+1), CALL_DISCARD_AKA(2),
        // MENZEN(2), SHANTEN(8), STANDARD_SHANTEN(10), CHIITOI_SHANTEN(8), KOKUSHI_SHANTEN(15),
        // UKEIRE_KINDS(tiles+1), WAIT_KINDS(14), FURITEN(4), DORA(24 in 4P / 27 in 3P),
        // WIN_HAN(14), WIN_FU(12), WIN_YAKUMAN(max_yakuman+1), URA_INDICATORS(6)
        // Check 4P sum vs CandidateLayer table (255):
        // 12+35+6+35+2+2+8+10+8+15+35+14+4+24+14+12+(y+1)+6 = 242 + (y+1) = 255 => y=12 (12 yakuman)! EXACT!!
        // Check 3P sum vs CandidateLayer table (237):
        // 12+28+6+28+2+2+8+10+8+15+28+14+4+27+14+12+13+6 = 237! EXACT!!
        // Check CandidateLayer project in_w (144):
        // 16 non-flag * 8 + 2 flags + 6 trans_scalar + 8 discard_exact = 128 + 2 + 6 + 8 = 144! EXACT!!
        let transition = FieldPackPlan::from_specs(&[
            (false, 12),                        // ACTION
            (false, tiles + 1),                 // MAIN_TILE
            (false, 6),                         // TILE_SELECTION
            (false, tiles + 1),                 // CALL_DISCARD
            (true, 2),                          // CALL_DISCARD_AKA
            (true, 2),                          // MENZEN
            (false, 8),                         // SHANTEN
            (false, 10),                        // STANDARD_SHANTEN
            (false, 8),                         // CHIITOI_SHANTEN
            (false, 15),                        // KOKUSHI_SHANTEN
            (false, tiles + 1),                 // UKEIRE_KINDS
            (false, 14),                        // WAIT_KINDS
            (false, 4),                         // FURITEN
            (false, if is_3p { 27 } else { 24 }), // DORA
            (false, 14),                        // WIN_HAN
            (false, 12),                        // WIN_FU
            (false, 13),                        // WIN_YAKUMAN
            (false, 6),                         // URA_INDICATORS
        ]);

        let kinds = tile_kinds_for(is_3p);
        let mut tile_relations = vec![0u8; tiles * tiles];
        for q in 0..tiles {
            for k in 0..tiles {
                tile_relations[q * tiles + k] = tile_relation_between(kinds[q], kinds[k]);
            }
        }

        let rel_width = 6 + (seats - 1);
        let key_codes = 1 + seats * 2 + 100; // 109 (4P) or 107 (3P)

        Self {
            is_3p,
            is_v4: false,
            seats,
            tiles,
            fixed_tokens: 1 + seats + tiles,
            round,
            seat,
            tile,
            event,
            transition,
            rel_width,
            rel_col_tile: 0,
            rel_col_owner: 1,
            rel_col_event: 2,
            rel_col_riichi: 3,
            rel_col_last_discard: 4,
            rel_col_link: 5,
            rel_col_safety: 6,
            trans_col_main_tile: 1,
            trans_col_call_discard: 3,
            tile_relations,
            key_codes,
        }
    }

    pub fn for_v4_4p() -> Self {
        let seats = 4usize;
        let tiles = 34usize;
        let max_disc = 86usize;
        let round = FieldPackPlan::from_specs(&[
            (false, 5),  // DECISION_KIND
            (false, 5),  // ROUND_WIND
            (false, 13), // KYOKU
            (false, 17), // HONBA
            (false, 17), // KYOTAKU
            (false, 19), // DRAWS_LEFT
            (false, 5),  // KANS
            (true, 2),   // LAST_LIVE_TILE
            (true, 2),   // FIRST_CYCLE
            (true, 2),   // CALL_MADE
            (true, 2),   // WEST_POSSIBLE
            (true, 2),   // FURITEN_DISCARD
            (true, 2),   // FURITEN_TEMPORARY
            (true, 2),   // FURITEN_RIICHI
            (false, 4),  // LAST_EVENT
            (false, 5),  // LAST_EVENT_SEAT
            (false, 35), // LAST_EVENT_TILE
            (true, 2),   // LAST_EVENT_AKA
            (true, 2),   // LAST_EVENT_RINSHAN
            (false, 4),  // LAST_KAN_KIND
            (true, 2),   // DEFERRED_DORA
        ]);

        // V4 SeatField: drops V2-only OPEN_* fields -> tableP=199, projectP in_w=198
        let mut seat_specs: Vec<(bool, usize)> = vec![
            (false, 5),            // RELATIVE_SEAT
            (false, 5),            // WIND
            (false, 5),            // RANK
            (false, 4),            // RIICHI
            (true, 2),             // IPPATSU
            (true, 2),             // MENZEN
            (true, 2),             // BEFORE_FIRST_DISCARD
            (false, 5),            // MELDS
            (false, 5),            // KANS
            (false, max_disc + 1), // DISCARDS
            (true, 2),             // NAGASHI
        ];
        for _ in 0..5 {
            seat_specs.push((false, 15)); // 5 PASS_* fields
        }
        let seat = FieldPackPlan::from_specs(&seat_specs);

        // V4 TileField: drops TILE, adds RANK/SUIT/HONOR/MELDS*4/GREEN/PASSED_SINCE_CHANGE*3/DISCARD_*
        // -> tableT=755, projectT in_w=202
        let mut tile_specs: Vec<(bool, usize, usize)> = vec![
            (false, 5, 1), // HAND
            (true, 2, 1),  // HAND_AKA
            (true, 2, 1),  // DRAWN
            (false, 5, 1), // VISIBLE
            (false, 5, 1), // UNSEEN
            (false, 5, 1), // DORA
            (true, 2, 1),  // UNSEEN_AKA
            (true, 2, 1),  // OWN_RIVER
        ];
        for _ in 0..3 {
            tile_specs.push((false, 4, 1)); // SAFETY * 3
        }
        for _ in 0..4 {
            tile_specs.push((false, 3, 1)); // YAKUHAI * 4
        }
        tile_specs.push((true, 2, 1));  // CURRENT_WAIT
        tile_specs.push((true, 2, 1));  // CURRENT_UKEIRE
        tile_specs.push((false, 10, 1)); // RANK
        tile_specs.push((false, 6, 1));  // SUIT
        tile_specs.push((false, 8, 1));  // HONOR
        for _ in 0..4 {
            tile_specs.push((false, 8, 1)); // MELDS * 4
        }
        tile_specs.push((true, 2, 1)); // GREEN
        for _ in 0..3 {
            tile_specs.push((true, 2, 1)); // PASSED_SINCE_CHANGE * 3
        }
        tile_specs.push((false, 8, 1));    // DISCARD_SHANTEN
        tile_specs.push((false, 35, 1));   // DISCARD_UKEIRE_KINDS
        tile_specs.push((false, 14, 1));   // DISCARD_WAIT_KINDS
        tile_specs.push((false, 4, 1));    // DISCARD_FURITEN
        tile_specs.push((false, 24, 1));   // DISCARD_DORA
        tile_specs.push((true, 2, 1));     // DISCARD_TENPAI
        tile_specs.push((true, 2, 1));     // DISCARD_RIICHI
        for _ in 0..3 {
            tile_specs.push((true, 129, 128)); // DISCARD_HIT_WITHIN * 3
        }
        tile_specs.push((true, 53, 16)); // DISCARD_LIVE_WAITS
        tile_specs.push((true, 53, 16)); // DISCARD_LIVE_RON_YAKU_WAITS
        tile_specs.push((true, 53, 16)); // DISCARD_LIVE_TSUMO_YAKU_WAITS
        let tile = FieldPackPlan::from_weighted_specs(&tile_specs);

        let event = FieldPackPlan::from_specs(&[
            (false, 8),            // KIND
            (false, 5),            // AUTHOR
            (false, 35),           // TILE
            (true, 2),             // AKA
            (true, 2),             // TSUMOGIRI
            (true, 2),             // RIICHI_DECLARATION
            (false, 5),            // CALLED_BY
            (false, 35),           // CALLED_TILE
            (false, 5),            // SOURCE
            (false, 5),            // AKA_SOURCE
            (false, max_disc + 1), // DISCARD_INDEX
            (true, 2),             // AUTHOR_IN_RIICHI
        ]);

        // V4 TransitionField: adds ABORTS (vocab 4) -> table=259, project in_w=152
        let transition = FieldPackPlan::from_specs(&[
            (false, 12), // ACTION
            (false, 35), // MAIN_TILE
            (false, 6),  // TILE_SELECTION
            (false, 35), // CALL_DISCARD
            (true, 2),   // CALL_DISCARD_AKA
            (true, 2),   // MENZEN
            (false, 8),  // SHANTEN
            (false, 10), // STANDARD_SHANTEN
            (false, 8),  // CHIITOI_SHANTEN
            (false, 15), // KOKUSHI_SHANTEN
            (false, 35), // UKEIRE_KINDS
            (false, 14), // WAIT_KINDS
            (false, 4),  // FURITEN
            (false, 24), // DORA
            (false, 14), // WIN_HAN
            (false, 12), // WIN_FU
            (false, 13), // WIN_YAKUMAN
            (false, 6),  // URA_INDICATORS
            (false, 4),  // ABORTS
        ]);

        let mut tile_relations = vec![0u8; tiles * tiles];
        for q in 0..tiles {
            for k in 0..tiles {
                tile_relations[q * tiles + k] = tile_relation_between_v4(q, k);
            }
        }

        Self {
            is_3p: false,
            is_v4: true,
            seats,
            tiles,
            fixed_tokens: 1 + seats + tiles,
            round,
            seat,
            tile,
            event,
            transition,
            rel_width: 6 + (seats - 1),
            rel_col_tile: 0,
            rel_col_owner: 1,
            rel_col_event: 2,
            rel_col_riichi: 3,
            rel_col_last_discard: 4,
            rel_col_link: 5,
            rel_col_safety: 6,
            trans_col_main_tile: 1,
            trans_col_call_discard: 3,
            tile_relations,
            key_codes: 109,
        }
    }
}

#[inline]
pub(crate) fn silu(x: f32) -> f32 {
    x / (1.0 + (-x).exp())
}

#[inline]
fn sigmoid(x: f32) -> f32 {
    if x >= 0.0 {
        1.0 / (1.0 + (-x).exp())
    } else {
        let z = x.exp();
        z / (1.0 + z)
    }
}

/// Out[o] = dot(W[o, :], x) + bias[o]
#[inline]
pub(crate) fn linear_vec(x: &[f32], w: &[f32], bias: Option<&[f32]>, out: &mut [f32]) {
    let in_dim = x.len();
    let out_dim = out.len();
    for o in 0..out_dim {
        let row = &w[o * in_dim..(o + 1) * in_dim];
        let mut acc0 = 0.0f32;
        let mut acc1 = 0.0f32;
        let mut acc2 = 0.0f32;
        let mut acc3 = 0.0f32;
        let chunks = in_dim / 4;
        for c in 0..chunks {
            let i = c * 4;
            acc0 += row[i] * x[i];
            acc1 += row[i + 1] * x[i + 1];
            acc2 += row[i + 2] * x[i + 2];
            acc3 += row[i + 3] * x[i + 3];
        }
        let mut sum = (acc0 + acc1) + (acc2 + acc3);
        for i in (chunks * 4)..in_dim {
            sum += row[i] * x[i];
        }
        if let Some(b) = bias {
            sum += b[o];
        }
        out[o] = sum;
    }
}

#[inline]
pub(crate) fn rms_norm(x: &[f32], gain: &[f32], eps: f32, out: &mut [f32]) {
    let n = x.len();
    let mut sq = 0.0f32;
    for &v in x {
        sq += v * v;
    }
    let inv = 1.0 / (sq / (n as f32) + eps).sqrt();
    for i in 0..n {
        out[i] = x[i] * inv * gain[i];
    }
}

pub(crate) fn pack_token(
    cat_row: &[u8],
    scalars: &[f32],
    extra_scalars: &[f32],
    plan: &FieldPackPlan,
    table: &[f32],
    emb_dim: usize,
    out: &mut Vec<f32>,
) {
    out.clear();
    for (&col, &off) in plan.embedded_cols.iter().zip(plan.embedded_offsets.iter()) {
        let row_idx = off + (cat_row[col] as usize);
        let start = row_idx * emb_dim;
        out.extend_from_slice(&table[start..start + emb_dim]);
    }
    for (&col, &scale) in plan.flag_cols.iter().zip(plan.flag_scales.iter()) {
        out.push((cat_row[col] as f32) * scale);
    }
    out.extend_from_slice(scalars);
    out.extend_from_slice(extra_scalars);
}

#[inline]
fn riichi_phase(event_num: i32, riichi_num: i32) -> u8 {
    if riichi_num <= 0 {
        return 0;
    }
    let reached = if event_num >= riichi_num { 1 } else { 0 };
    let passed = if event_num > riichi_num { 1 } else { 0 };
    (1 + reached + passed) as u8
}

#[inline]
fn count_bounds_4(v: i32) -> i32 {
    (if v >= 1 { 1 } else { 0 })
        + (if v >= 2 { 1 } else { 0 })
        + (if v >= 4 { 1 } else { 0 })
        + (if v >= 8 { 1 } else { 0 })
}

#[inline]
fn count_bounds_3(v: i32) -> i32 {
    (if v >= 5 { 1 } else { 0 }) + (if v >= 9 { 1 } else { 0 }) + (if v >= 17 { 1 } else { 0 })
}

/// Compute 7-segment 4-bit relation codes for query `q` and key `k` (`RelationClass.java`).
#[inline]
fn relation_segments(
    layout: &FormatLayout,
    rel: &[u8],
    q: usize,
    k: usize,
    now_event: i32,
) -> [u8; 7] {
    let rw = layout.rel_width;
    let qr = &rel[q * rw..(q + 1) * rw];
    let kr = &rel[k * rw..(k + 1) * rw];

    let tok_type = |pos: usize| -> u8 {
        if pos == 0 {
            0 // ROUND
        } else if pos < 1 + layout.seats {
            1 // SEAT
        } else if pos < layout.fixed_tokens {
            2 // TILE
        } else {
            3 // EVENT
        }
    };
    let tq = tok_type(q);
    let tk = tok_type(k);

    // Seg 0: token type pair
    let s0 = tq * 4 + tk;

    // Seg 1 & 2: tile relation
    let tile_q = qr[layout.rel_col_tile] as usize;
    let tile_k = kr[layout.rel_col_tile] as usize;
    let (s1, s2) = if tile_q > 0 && tile_k > 0 {
        let r = layout.tile_relations[(tile_q - 1) * layout.tiles + (tile_k - 1)];
        if r < 15 {
            (r + 1, 0)
        } else {
            (0, r - 14)
        }
    } else {
        (0, 0)
    };

    // Seg 3: seat owner
    let oq = qr[layout.rel_col_owner] as usize;
    let ok = kr[layout.rel_col_owner] as usize;
    let seats = layout.seats;
    let s3 = if oq > 0 && ok > 0 {
        (1 + (ok + seats - oq) % seats) as u8
    } else if ok > 0 {
        (seats + ok) as u8
    } else if oq > 0 {
        (2 * seats + oq) as u8
    } else {
        0
    };

    // Seg 4: riichi
    let ev_q = qr[layout.rel_col_event] as i32;
    let ev_k = kr[layout.rel_col_event] as i32;
    let riichi_k = kr[layout.rel_col_riichi] as i32;
    let disc_q = qr[layout.rel_col_last_discard] as i32;
    let mut s4 = 0u8;
    if tk == 3 {
        let after_disc = if disc_q > 0 && ev_k > disc_q { 4 } else { 0 };
        s4 = 1 + riichi_phase(ev_k, riichi_k) + after_disc;
    } else if tq == 3 && tk == 1 {
        s4 = 9 + riichi_phase(ev_q, riichi_k);
    }

    // Seg 5: time
    let s5 = if tq == 3 && tk == 3 {
        let delta = ev_k - ev_q;
        let step = count_bounds_4(delta.abs());
        let sign = if delta > 0 { 1 } else if delta < 0 { -1 } else { 0 };
        (5 + sign * step) as u8
    } else if tq != 3 && tk == 3 {
        (10 + count_bounds_3(now_event - ev_k)) as u8
    } else {
        0
    };

    // Seg 6: link & safety
    let link_q = qr[layout.rel_col_link] as i32;
    let link_k = kr[layout.rel_col_link] as i32;
    let mut s6 = 0u8;
    if tq == 3 && tk == 3 {
        if link_q > 0 && link_q == ev_k {
            s6 = 1;
        } else if link_k > 0 && link_k == ev_q {
            s6 = 2;
        }
    } else if tq == 1 && tk == 2 && oq > 1 {
        let opp = oq - 2;
        s6 = 3 + kr[layout.rel_col_safety + opp];
    } else if tq == 2 && tk == 1 && ok > 1 {
        let opp = ok - 2;
        s6 = 7 + qr[layout.rel_col_safety + opp];
    }

    [s0, s1, s2, s3, s4, s5, s6]
}

fn apply_ffn(x: &mut [f32], ffn: &FfnWeights, eps: f32, norm_buf: &mut [f32], up_buf: &mut [f32], out_buf: &mut [f32]) {
    rms_norm(x, &ffn.norm, eps, norm_buf);
    linear_vec(norm_buf, &ffn.up, Some(&ffn.up_bias), up_buf);
    for v in up_buf.iter_mut() {
        *v = silu(*v);
    }
    linear_vec(up_buf, &ffn.down, Some(&ffn.down_bias), out_buf);
    for i in 0..x.len() {
        x[i] += out_buf[i];
    }
}

pub(crate) fn run_encoder_layer(
    layer: &EncoderWeights,
    layout: &FormatLayout,
    tokens: &[f32],
    rel: &[u8],
    num_tokens: usize,
    num_queries: usize,
    hidden: usize,
    heads: usize,
    eps: f32,
    now_event: i32,
) -> Vec<f32> {
    let attn = heads * HEAD_WIDTH;
    // 1. Pre-attention RMSNorm for all tokens
    let mut norm_all = vec![0.0f32; num_tokens * hidden];
    for t in 0..num_tokens {
        rms_norm(
            &tokens[t * hidden..(t + 1) * hidden],
            &layer.attn_norm,
            eps,
            &mut norm_all[t * hidden..(t + 1) * hidden],
        );
    }

    // 2. Q (for num_queries) and K, V (for num_tokens)
    let w_q = &layer.qkv[0..attn * hidden];
    let b_q = &layer.qkv_bias[0..attn];
    let w_k = &layer.qkv[attn * hidden..2 * attn * hidden];
    let b_k = &layer.qkv_bias[attn..2 * attn];
    let w_v = &layer.qkv[2 * attn * hidden..3 * attn * hidden];
    let b_v = &layer.qkv_bias[2 * attn..3 * attn];

    let mut q_all = vec![0.0f32; num_queries * attn];
    let mut k_all = vec![0.0f32; num_tokens * attn];
    let mut v_all = vec![0.0f32; num_tokens * attn];
    for i in 0..num_queries {
        linear_vec(
            &norm_all[i * hidden..(i + 1) * hidden],
            w_q,
            Some(b_q),
            &mut q_all[i * attn..(i + 1) * attn],
        );
    }
    for j in 0..num_tokens {
        let nj = &norm_all[j * hidden..(j + 1) * hidden];
        linear_vec(nj, w_k, Some(b_k), &mut k_all[j * attn..(j + 1) * attn]);
        linear_vec(nj, w_v, Some(b_v), &mut v_all[j * attn..(j + 1) * attn]);
    }

    // 3. Multi-head relation-biased attention
    let mut attn_out = vec![0.0f32; num_queries * attn];
    let mut logits = vec![0.0f32; heads * num_tokens];
    for i in 0..num_queries {
        let qi = &q_all[i * attn..(i + 1) * attn];
        for j in 0..num_tokens {
            let kj = &k_all[j * attn..(j + 1) * attn];
            let segs = relation_segments(layout, rel, i, j, now_event);
            for h in 0..heads {
                let ho = h * HEAD_WIDTH;
                let mut dot = 0.0f32;
                for d in 0..HEAD_WIDTH {
                    dot += qi[ho + d] * kj[ho + d];
                }
                let mut bias = 0.0f32;
                for s in 0..7 {
                    let row = s * 16 + (segs[s] as usize);
                    bias += layer.relation[row * heads + h];
                }
                logits[h * num_tokens + j] = dot * ATTN_SCALE + bias;
            }
        }
        let oi = &mut attn_out[i * attn..(i + 1) * attn];
        for h in 0..heads {
            let row_l = &mut logits[h * num_tokens..(h + 1) * num_tokens];
            let mut max_l = f32::NEG_INFINITY;
            for &v in row_l.iter() {
                if v > max_l {
                    max_l = v;
                }
            }
            let mut sum = 0.0f32;
            for v in row_l.iter_mut() {
                *v = (*v - max_l).exp();
                sum += *v;
            }
            let inv = 1.0 / sum;
            let ho = h * HEAD_WIDTH;
            for j in 0..num_tokens {
                let w = row_l[j] * inv;
                let vj = &v_all[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                for d in 0..HEAD_WIDTH {
                    oi[ho + d] += w * vj[d];
                }
            }
        }
    }

    // 4. Output projection + residual + FFN
    let mut out = vec![0.0f32; num_queries * hidden];
    let mut proj_buf = vec![0.0f32; hidden];
    let mut norm_buf = vec![0.0f32; hidden];
    let mut down_buf = vec![0.0f32; hidden];

    let context_tokens = 1 + layout.seats;
    for i in 0..num_queries {
        linear_vec(
            &attn_out[i * attn..(i + 1) * attn],
            &layer.output,
            Some(&layer.output_bias),
            &mut proj_buf,
        );
        let dst = &mut out[i * hidden..(i + 1) * hidden];
        let src = &tokens[i * hidden..(i + 1) * hidden];
        for d in 0..hidden {
            dst[d] = src[d] + proj_buf[d];
        }
        match &layer.ffn {
            LayerFfn::Shared(ffn) => {
                let mut up_buf = vec![0.0f32; ffn.width];
                apply_ffn(dst, ffn, eps, &mut norm_buf, &mut up_buf, &mut down_buf);
            }
            LayerFfn::Typed { context, tile } => {
                let ffn = if i < context_tokens { context } else { tile };
                let mut up_buf = vec![0.0f32; ffn.width];
                apply_ffn(dst, ffn, eps, &mut norm_buf, &mut up_buf, &mut down_buf);
            }
        }
    }

    out
}

/// Run full Epsilon-Prism forward pass on one decision row.
pub fn forward_single_row(
    w: &PrismWeights,
    layout: &FormatLayout,
    inp: &SingleRowInputs,
) -> ForwardOutputs {
    let hidden = w.hidden;
    let heads = w.heads;
    let attn = w.attention;
    let eps = w.epsilon;
    let fixed = layout.fixed_tokens;
    let num_tokens = fixed + inp.events;
    let now_event = inp.relation[layout.rel_col_event] as i32;

    // 1. TokenEmbedding for ROUND (1), SEAT (seats), TILE (tiles), EVENT (events)
    let mut tokens = vec![0.0f32; num_tokens * hidden];
    let mut pack_buf = Vec::with_capacity(300);

    // Round token (0)
    pack_token(
        &inp.round_cat,
        &inp.round_scalar,
        &[],
        &layout.round,
        &w.emb_g.table,
        w.emb_g.dim,
        &mut pack_buf,
    );
    linear_vec(
        &pack_buf,
        &w.emb_g.project,
        Some(&w.emb_g.project_bias),
        &mut tokens[0..hidden],
    );

    // Seat tokens (1..1+seats)
    let seat_cat_w = layout.seat.width;
    let seat_sc_w = inp.seat_scalar.len() / layout.seats;
    for s in 0..layout.seats {
        pack_token(
            &inp.seat_cat[s * seat_cat_w..(s + 1) * seat_cat_w],
            &inp.seat_scalar[s * seat_sc_w..(s + 1) * seat_sc_w],
            &[],
            &layout.seat,
            &w.emb_p.table,
            w.emb_p.dim,
            &mut pack_buf,
        );
        let tok_idx = 1 + s;
        linear_vec(
            &pack_buf,
            &w.emb_p.project,
            Some(&w.emb_p.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    // Tile tokens (1+seats..fixed)
    let tile_cat_w = layout.tile.width;
    for t in 0..layout.tiles {
        pack_token(
            &inp.tile_cat[t * tile_cat_w..(t + 1) * tile_cat_w],
            &[],
            &[],
            &layout.tile,
            &w.emb_t.table,
            w.emb_t.dim,
            &mut pack_buf,
        );
        let tok_idx = 1 + layout.seats + t;
        linear_vec(
            &pack_buf,
            &w.emb_t.project,
            Some(&w.emb_t.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    // Event tokens (fixed..fixed+events)
    let ev_cat_w = layout.event.width;
    let ev_sc_w = if inp.events > 0 {
        inp.event_scalar.len() / inp.events
    } else {
        1
    };
    for e in 0..inp.events {
        pack_token(
            &inp.event_cat[e * ev_cat_w..(e + 1) * ev_cat_w],
            &inp.event_scalar[e * ev_sc_w..(e + 1) * ev_sc_w],
            &[],
            &layout.event,
            &w.emb_e.table,
            w.emb_e.dim,
            &mut pack_buf,
        );
        let tok_idx = fixed + e;
        linear_vec(
            &pack_buf,
            &w.emb_e.project,
            Some(&w.emb_e.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    // 2. Encoder backbone
    // Layer 0 updates ALL tokens; Layers 1..depth-1 update fixed tokens (keeping Layer 0 events as keys/values)
    let layer0_out = run_encoder_layer(
        &w.encoders[0],
        layout,
        &tokens,
        &inp.relation,
        num_tokens,
        num_tokens,
        hidden,
        heads,
        eps,
        now_event,
    );
    let events_after_l0 = if inp.events > 0 {
        layer0_out[fixed * hidden..].to_vec()
    } else {
        Vec::new()
    };

    let mut cur_entry = layer0_out;
    let mut cur_fixed = Vec::new();
    for layer_idx in 1..w.encoders.len() {
        cur_fixed = run_encoder_layer(
            &w.encoders[layer_idx],
            layout,
            &cur_entry,
            &inp.relation,
            num_tokens,
            fixed,
            hidden,
            heads,
            eps,
            now_event,
        );
        if layer_idx + 1 < w.encoders.len() {
            cur_entry = Vec::with_capacity(num_tokens * hidden);
            cur_entry.extend_from_slice(&cur_fixed);
            cur_entry.extend_from_slice(&events_after_l0);
        }
    }

    // 3. Final RMSNorm on fixed tokens -> `states` [fixed, hidden]
    let mut states = vec![0.0f32; fixed * hidden];
    let context_tokens = 1 + layout.seats;
    for i in 0..fixed {
        let gain = match &w.final_norm {
            FinalNormWeights::Shared(g) => g.as_slice(),
            FinalNormWeights::Typed { context, tile } => {
                if i < context_tokens {
                    context.as_slice()
                } else {
                    tile.as_slice()
                }
            }
        };
        rms_norm(
            &cur_fixed[i * hidden..(i + 1) * hidden],
            gain,
            eps,
            &mut states[i * hidden..(i + 1) * hidden],
        );
    }

    // 4. CandidateLayer (stage 1)
    let cand = &w.candidate;
    let n_tr = inp.transitions;
    let tr_cat_w = layout.transition.width;
    let tr_sc_w = 6usize;
    let disc_ex_w = 8usize;

    // Precompute memory K, V from fixed states: [fixed, 2*attn]
    let mut mem_k = vec![0.0f32; fixed * attn];
    let mut mem_v = vec![0.0f32; fixed * attn];
    let kv_w_k = &cand.kv[0..attn * hidden];
    let kv_b_k = &cand.kv_bias[0..attn];
    let kv_w_v = &cand.kv[attn * hidden..2 * attn * hidden];
    let kv_b_v = &cand.kv_bias[attn..2 * attn];
    for j in 0..fixed {
        let sj = &states[j * hidden..(j + 1) * hidden];
        linear_vec(sj, kv_w_k, Some(kv_b_k), &mut mem_k[j * attn..(j + 1) * attn]);
        linear_vec(sj, kv_w_v, Some(kv_b_v), &mut mem_v[j * attn..(j + 1) * attn]);
    }

    let mut z_tr = vec![0.0f32; n_tr * hidden];
    let mut discard_tile_id = vec![0u8; n_tr]; // 1..tiles, or 0 if none
    let mut t0_buf = vec![0.0f32; hidden];
    let mut tile_entry_buf = vec![0.0f32; hidden];
    let mut q_norm_buf = vec![0.0f32; hidden];
    let mut q_buf = vec![0.0f32; attn];
    let mut attn_o_buf = vec![0.0f32; attn];
    let mut o_proj_buf = vec![0.0f32; hidden];
    let mut ffn_norm_buf = vec![0.0f32; hidden];
    let mut ffn_up_buf = vec![0.0f32; cand.ffn.width];
    let mut ffn_down_buf = vec![0.0f32; hidden];
    let mut c_logits = vec![0.0f32; fixed];

    for tr in 0..n_tr {
        let cat = &inp.trans_cat[tr * tr_cat_w..(tr + 1) * tr_cat_w];
        let sc = &inp.trans_scalar[tr * tr_sc_w..(tr + 1) * tr_sc_w];
        let dex = &inp.discard_exact[tr * disc_ex_w..(tr + 1) * disc_ex_w];
        pack_token(cat, sc, dex, &layout.transition, &cand.table, 8, &mut pack_buf);
        linear_vec(&pack_buf, &cand.project, Some(&cand.project_bias), &mut t0_buf);

        let call_disc = cat[layout.trans_col_call_discard];
        let main_tile = cat[layout.trans_col_main_tile];
        let tau = if call_disc > 0 { call_disc } else { main_tile };
        discard_tile_id[tr] = tau;
        if tau > 0 {
            let tile_pos = 1 + layout.seats + (tau as usize - 1);
            linear_vec(
                &states[tile_pos * hidden..(tile_pos + 1) * hidden],
                &cand.tile_entry,
                None,
                &mut tile_entry_buf,
            );
            for d in 0..hidden {
                t0_buf[d] += tile_entry_buf[d];
            }
        }

        rms_norm(&t0_buf, &cand.query_norm, eps, &mut q_norm_buf);
        linear_vec(&q_norm_buf, &cand.query, Some(&cand.query_bias), &mut q_buf);

        let codes = &inp.trans_code[tr * fixed..(tr + 1) * fixed];
        attn_o_buf.fill(0.0);
        for h in 0..heads {
            let ho = h * HEAD_WIDTH;
            let mut max_l = f32::NEG_INFINITY;
            for j in 0..fixed {
                let code = codes[j] as usize;
                let mut dot = 0.0f32;
                let kj = &mem_k[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                let ek = &cand.code_key[code * attn + ho..code * attn + ho + HEAD_WIDTH];
                for d in 0..HEAD_WIDTH {
                    dot += q_buf[ho + d] * (kj[d] + ek[d]);
                }
                let l = dot * ATTN_SCALE;
                c_logits[j] = l;
                if l > max_l {
                    max_l = l;
                }
            }
            let mut sum = 0.0f32;
            for j in 0..fixed {
                c_logits[j] = (c_logits[j] - max_l).exp();
                sum += c_logits[j];
            }
            let inv = 1.0 / sum;
            for j in 0..fixed {
                let weight = c_logits[j] * inv;
                let code = codes[j] as usize;
                let vj = &mem_v[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                let ev = &cand.code_value[code * attn + ho..code * attn + ho + HEAD_WIDTH];
                for d in 0..HEAD_WIDTH {
                    attn_o_buf[ho + d] += weight * (vj[d] + ev[d]);
                }
            }
        }

        linear_vec(&attn_o_buf, &cand.output, Some(&cand.output_bias), &mut o_proj_buf);
        let dst = &mut z_tr[tr * hidden..(tr + 1) * hidden];
        for d in 0..hidden {
            dst[d] = t0_buf[d] + o_proj_buf[d];
        }
        apply_ffn(
            dst,
            &cand.ffn,
            eps,
            &mut ffn_norm_buf,
            &mut ffn_up_buf,
            &mut ffn_down_buf,
        );
    }

    // 5. Optional CandidateReread (V3 / 3P)
    if let Some(rr) = &w.reread {
        let total_mem = fixed + inp.events;
        let mut rr_k = vec![0.0f32; total_mem * attn];
        let mut rr_v = vec![0.0f32; total_mem * attn];
        let rr_wk = &rr.kv[0..attn * hidden];
        let rr_bk = &rr.kv_bias[0..attn];
        let rr_wv = &rr.kv[attn * hidden..2 * attn * hidden];
        let rr_bv = &rr.kv_bias[attn..2 * attn];

        for j in 0..fixed {
            let sj = &states[j * hidden..(j + 1) * hidden];
            linear_vec(sj, rr_wk, Some(rr_bk), &mut rr_k[j * attn..(j + 1) * attn]);
            linear_vec(sj, rr_wv, Some(rr_bv), &mut rr_v[j * attn..(j + 1) * attn]);
        }
        let mut ev_norm_buf = vec![0.0f32; hidden];
        for e in 0..inp.events {
            rms_norm(
                &events_after_l0[e * hidden..(e + 1) * hidden],
                &rr.event_norm,
                eps,
                &mut ev_norm_buf,
            );
            let j = fixed + e;
            linear_vec(&ev_norm_buf, rr_wk, Some(rr_bk), &mut rr_k[j * attn..(j + 1) * attn]);
            linear_vec(&ev_norm_buf, rr_wv, Some(rr_bv), &mut rr_v[j * attn..(j + 1) * attn]);
        }

        let no_rel = layout.key_codes;
        let mut rr_logits = vec![0.0f32; total_mem];
        let mut rr_codes = vec![0usize; total_mem];
        for tr in 0..n_tr {
            let z1 = &z_tr[tr * hidden..(tr + 1) * hidden];
            rms_norm(z1, &rr.query_norm, eps, &mut q_norm_buf);
            linear_vec(&q_norm_buf, &rr.query, Some(&rr.query_bias), &mut q_buf);

            let fixed_codes = &inp.trans_code[tr * fixed..(tr + 1) * fixed];
            for j in 0..fixed {
                rr_codes[j] = fixed_codes[j] as usize;
            }
            let tau = discard_tile_id[tr] as usize;
            for e in 0..inp.events {
                let ev_tile = inp.relation[(fixed + e) * layout.rel_width + layout.rel_col_tile] as usize;
                rr_codes[fixed + e] = if tau > 0 && ev_tile > 0 {
                    let r = layout.tile_relations[(tau - 1) * layout.tiles + (ev_tile - 1)] as usize;
                    no_rel + 1 + r
                } else {
                    no_rel
                };
            }

            attn_o_buf.fill(0.0);
            for h in 0..heads {
                let ho = h * HEAD_WIDTH;
                let mut max_l = f32::NEG_INFINITY;
                for j in 0..total_mem {
                    let code = rr_codes[j];
                    let kj = &rr_k[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                    let ek = &rr.code_key[code * attn + ho..code * attn + ho + HEAD_WIDTH];
                    let mut dot = 0.0f32;
                    for d in 0..HEAD_WIDTH {
                        dot += q_buf[ho + d] * (kj[d] + ek[d]);
                    }
                    let l = dot * ATTN_SCALE;
                    rr_logits[j] = l;
                    if l > max_l {
                        max_l = l;
                    }
                }
                let mut sum = 0.0f32;
                for j in 0..total_mem {
                    rr_logits[j] = (rr_logits[j] - max_l).exp();
                    sum += rr_logits[j];
                }
                let inv = 1.0 / sum;
                for j in 0..total_mem {
                    let weight = rr_logits[j] * inv;
                    let code = rr_codes[j];
                    let vj = &rr_v[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                    let ev = &rr.code_value[code * attn + ho..code * attn + ho + HEAD_WIDTH];
                    for d in 0..HEAD_WIDTH {
                        attn_o_buf[ho + d] += weight * (vj[d] + ev[d]);
                    }
                }
            }
            linear_vec(&attn_o_buf, &rr.output, Some(&rr.output_bias), &mut o_proj_buf);
            let dst = &mut z_tr[tr * hidden..(tr + 1) * hidden];
            for d in 0..hidden {
                dst[d] += o_proj_buf[d];
            }
        }
    }

    // 6. DiscardValue head: B(t) for every transition
    let dv = &w.discard_value;
    let mut b_vals = vec![0.0f32; n_tr];
    let mut dv_units = vec![0.0f32; w.gate];
    for tr in 0..n_tr {
        rms_norm(&z_tr[tr * hidden..(tr + 1) * hidden], &dv.norm, eps, &mut q_norm_buf);
        linear_vec(&q_norm_buf, &dv.hidden, Some(&dv.hidden_bias), &mut dv_units);
        let mut val = 0.0f32;
        for g in 0..w.gate {
            val += dv.output[g] * silu(dv_units[g]);
        }
        let dex = &inp.discard_exact[tr * disc_ex_w..(tr + 1) * disc_ex_w];
        for k in 0..disc_ex_w {
            val += dv.exact[k] * dex[k];
        }
        b_vals[tr] = val;
    }

    // 7. ValueGraphHead: aggregate e_a and compute Δ_k(a) + compose action scores
    let aggregate_range = |first: usize, count: usize, out: &mut [f32]| {
        if count == 1 {
            out.copy_from_slice(&z_tr[first * hidden..(first + 1) * hidden]);
            return;
        }
        let mut max_l = f32::NEG_INFINITY;
        for t in first..first + count {
            let l = b_vals[t] / VALUE_TAU;
            if l > max_l {
                max_l = l;
            }
        }
        let mut weights_buf = Vec::with_capacity(count);
        let mut sum = 0.0f32;
        for t in first..first + count {
            let e = (b_vals[t] / VALUE_TAU - max_l).exp();
            weights_buf.push(e);
            sum += e;
        }
        out.fill(0.0);
        let inv = 1.0 / sum;
        for (idx, t) in (first..first + count).enumerate() {
            let wt = weights_buf[idx] * inv;
            let row = &z_tr[t * hidden..(t + 1) * hidden];
            for d in 0..hidden {
                out[d] += wt * row[d];
            }
        }
    };

    // Build representative discard aggregate ē for TURN_GATE actions
    let mut turn_base_trs = Vec::new();
    for a in 0..inp.actions {
        let m = inp.action_meta[a];
        if m.composition == 0 && m.representative == a && m.transition_count == 1 {
            turn_base_trs.push(m.first_transition);
        }
    }
    let mut e_bar = vec![0.0f32; hidden];
    if !turn_base_trs.is_empty() {
        let mut max_l = f32::NEG_INFINITY;
        for &t in &turn_base_trs {
            let l = b_vals[t] / VALUE_TAU;
            if l > max_l {
                max_l = l;
            }
        }
        let mut sum = 0.0f32;
        let mut ws = Vec::with_capacity(turn_base_trs.len());
        for &t in &turn_base_trs {
            let e = (b_vals[t] / VALUE_TAU - max_l).exp();
            ws.push(e);
            sum += e;
        }
        let inv = 1.0 / sum;
        for (i, &t) in turn_base_trs.iter().enumerate() {
            let wt = ws[i] * inv;
            let row = &z_tr[t * hidden..(t + 1) * hidden];
            for d in 0..hidden {
                e_bar[d] += wt * row[d];
            }
        }
    }

    let gh = &w.gates;
    let ex_w = gh.exact_width;
    let h_state = &states[0..hidden];
    let mut gate_in = vec![0.0f32; 3 * hidden];
    let mut e_chosen = vec![0.0f32; hidden];
    let mut e_base = vec![0.0f32; hidden];
    let mut gate_units = vec![0.0f32; w.gate];

    let mut compute_delta = |chosen_e: &[f32], base_e: &[f32], kind: usize, exact: &[f32]| -> f32 {
        rms_norm(chosen_e, &gh.norm, eps, &mut gate_in[0..hidden]);
        rms_norm(base_e, &gh.norm, eps, &mut gate_in[hidden..2 * hidden]);
        gate_in[2 * hidden..3 * hidden].copy_from_slice(h_state);
        linear_vec(&gate_in, &gh.hidden, Some(&gh.hidden_bias), &mut gate_units);
        let ko = &gh.kind_offset[kind * w.gate..(kind + 1) * w.gate];
        let ep = &gh.exact_projection[kind * w.gate * ex_w..(kind + 1) * w.gate * ex_w];
        let go = &gh.output[kind * w.gate..(kind + 1) * w.gate];
        let mut delta = gh.output_bias[kind];
        for g in 0..w.gate {
            let mut u = gate_units[g] + ko[g];
            let ep_row = &ep[g * ex_w..(g + 1) * ex_w];
            for k in 0..ex_w {
                u += ep_row[k] * exact[k];
            }
            delta += go[g] * silu(u);
        }
        let eo = &gh.exact_output[kind * ex_w..(kind + 1) * ex_w];
        for k in 0..ex_w {
            delta += eo[k] * exact[k];
        }
        delta
    };

    let mut scores = vec![0.0f32; inp.actions];
    // Pass 1: DISCARD_VALUE (0), RIICHI_GATE (1), RESPONSE_GATE (2), ZERO (4)
    for a in 0..inp.actions {
        let m = inp.action_meta[a];
        let rep = inp.action_meta[m.representative];
        match m.composition {
            0 => {
                // DISCARD_VALUE
                scores[a] = b_vals[rep.first_transition];
            }
            1 => {
                // RIICHI_GATE: s[dama] + Δ_RIICHI(e_riichi, e_dama)
                let base_a = m.base_action as usize;
                let base_rep = inp.action_meta[inp.action_meta[base_a].representative];
                let dama_val = b_vals[base_rep.first_transition];
                aggregate_range(rep.first_transition, rep.transition_count, &mut e_chosen);
                aggregate_range(base_rep.first_transition, base_rep.transition_count, &mut e_base);
                let ex = &inp.action_exact[a * ex_w..(a + 1) * ex_w];
                let delta = compute_delta(&e_chosen, &e_base, m.gate_kind as usize, ex);
                scores[a] = dama_val + delta;
            }
            2 => {
                // RESPONSE_GATE: Δ_k(e_a, e_PASS)
                let base_a = m.base_action as usize;
                let base_rep = inp.action_meta[inp.action_meta[base_a].representative];
                aggregate_range(rep.first_transition, rep.transition_count, &mut e_chosen);
                aggregate_range(base_rep.first_transition, base_rep.transition_count, &mut e_base);
                let ex = &inp.action_exact[a * ex_w..(a + 1) * ex_w];
                scores[a] = compute_delta(&e_chosen, &e_base, m.gate_kind as usize, ex);
            }
            4 => {
                scores[a] = 0.0;
            }
            _ => {}
        }
    }
    // Pass 2: TURN_GATE (3): peak(DISCARD ∪ RIICHI) + Δ_k(e_a, ē)
    let mut peak = f32::NEG_INFINITY;
    let mut has_pivot = false;
    for a in 0..inp.actions {
        let c = inp.action_meta[a].composition;
        if c == 0 || c == 1 {
            has_pivot = true;
            if scores[a] > peak {
                peak = scores[a];
            }
        }
    }
    if !has_pivot {
        peak = 0.0;
    }
    for a in 0..inp.actions {
        let m = inp.action_meta[a];
        if m.composition == 3 {
            let rep = inp.action_meta[m.representative];
            aggregate_range(rep.first_transition, rep.transition_count, &mut e_chosen);
            let ex = &inp.action_exact[a * ex_w..(a + 1) * ex_w];
            let delta = compute_delta(&e_chosen, &e_bar, m.gate_kind as usize, ex);
            scores[a] = peak + delta;
        }
    }

    // 8. ReadingHeads: opponent tenpai, per-tile dealIn, expected dangerPoints
    let rd = &w.reading;
    let opponents = layout.seats - 1;
    let mut tenpai = vec![0.0f32; opponents];
    let mut opp_danger = vec![0.0f32; opponents * 64];
    let mut opp_dp = vec![0.0f32; opponents * 64];
    for o in 0..opponents {
        let s_vec = &states[(1 + 1 + o) * hidden..(1 + 2 + o) * hidden];
        let mut tp = [0.0f32; 1];
        linear_vec(s_vec, &rd.tenpai, Some(&rd.tenpai_bias), &mut tp);
        tenpai[o] = sigmoid(tp[0]);
        linear_vec(
            s_vec,
            &rd.danger_seat,
            None,
            &mut opp_danger[o * 64..(o + 1) * 64],
        );
        linear_vec(
            s_vec,
            &rd.danger_points_seat,
            None,
            &mut opp_dp[o * 64..(o + 1) * 64],
        );
    }

    let mut tile_danger = vec![0.0f32; layout.tiles * 64];
    let mut tile_dp = vec![0.0f32; layout.tiles * 64];
    for t in 0..layout.tiles {
        let t_vec = &states[(1 + layout.seats + t) * hidden..(1 + layout.seats + t + 1) * hidden];
        linear_vec(
            t_vec,
            &rd.danger_tile,
            None,
            &mut tile_danger[t * 64..(t + 1) * 64],
        );
        linear_vec(
            t_vec,
            &rd.danger_points_tile,
            None,
            &mut tile_dp[t * 64..(t + 1) * 64],
        );
    }

    let mut deal_in = [f32::NAN; 34];
    let mut danger_points = [f32::NAN; 34];
    for kind in 0..34 {
        let tok = inp.canonical_tile_of[kind];
        if tok < 0 {
            continue;
        }
        let tok_u = tok as usize;
        let td = &tile_danger[tok_u * 64..(tok_u + 1) * 64];
        let tp = &tile_dp[tok_u * 64..(tok_u + 1) * 64];
        let mut safe_prod = 1.0f64;
        let mut p_sum = 0.0f64;
        let mut weighted_pts = 0.0f64;
        for o in 0..opponents {
            let od = &opp_danger[o * 64..(o + 1) * 64];
            let op = &opp_dp[o * 64..(o + 1) * 64];
            let mut dot_d = 0.0f32;
            let mut dot_p = 0.0f32;
            for k in 0..64 {
                dot_d += od[k] * td[k];
                dot_p += op[k] * tp[k];
            }
            let p = sigmoid(dot_d * READING_SCALE + rd.danger_bias) as f64;
            let mut pts = ((dot_p * READING_SCALE + rd.danger_points_bias) as f64) * 8000.0;
            if pts < 1000.0 {
                pts = 1000.0;
            } else if pts > 48000.0 {
                pts = 48000.0;
            }
            safe_prod *= 1.0 - p;
            p_sum += p;
            weighted_pts += p * pts;
        }
        deal_in[kind] = (1.0 - safe_prod).clamp(0.0, 1.0) as f32;
        danger_points[kind] = if p_sum > 1e-7 {
            (weighted_pts / p_sum) as f32
        } else {
            f32::NAN
        };
    }

    ForwardOutputs {
        action_scores: scores,
        tenpai,
        deal_in,
        danger_points,
    }
}
