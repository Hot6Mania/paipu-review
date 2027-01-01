//! Exact Epsilon-Prism feature encoder (`InputSchema`, `Tokenizer`, `SuitCanonicalizer`,
//! `EventTable`, `TileSafety`, `ScoreLadder`, `WaitProjection`, `WinFacts`) for 4P & 3P.

use crate::mahjong::*;
use crate::model::{ActionMeta, FormatLayout, SingleRowInputs};

#[inline]
fn round_bf16(x: f32) -> f32 {
    if !x.is_finite() {
        return x;
    }
    let bits = x.to_bits();
    let lsb = (bits >> 16) & 1;
    let rounded = bits.wrapping_add(0x7FFF + lsb) & 0xFFFF_0000;
    f32::from_bits(rounded)
}

/// Public event recorded during a round (relative to absolute seats).
#[derive(Debug, Clone)]
pub struct PubEvent {
    pub kind: PubEventKind,
    pub abs_author: usize,
    pub tile: usize, // discard tile, meld base, or PEI for nuki
    pub aka: bool,
    pub tsumogiri: bool,
    pub riichi: bool,
    pub abs_called_by: i32, // -1 if uncalled
    pub meld: Option<Meld>,
    pub link_ev: i32, // -1 if none
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PubEventKind {
    Discard,
    Chi,
    Pon,
    Daiminkan,
    Ankan,
    Kakan,
    Nuki,
}

impl PubEventKind {
    pub fn vocab_id(self, is_3p: bool) -> u8 {
        if !is_3p {
            match self {
                Self::Discard => 1,
                Self::Chi => 2,
                Self::Pon => 3,
                Self::Daiminkan => 4,
                Self::Ankan => 5,
                Self::Kakan => 6,
                Self::Nuki => 0,
            }
        } else {
            match self {
                Self::Discard => 1,
                Self::Pon => 2,
                Self::Daiminkan => 3,
                Self::Ankan => 4,
                Self::Kakan => 5,
                Self::Nuki => 6,
                Self::Chi => 0,
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecisionKind {
    Turn = 0,
    Response = 1,
    Chankan = 2,
    PostCallDahai = 3,
    NukiResponse = 4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LastEventKind {
    None,
    Draw,
    Discard,
    KanAttempt,
    Nuki,
}

impl LastEventKind {
    pub fn vocab_id(self) -> u8 {
        match self {
            Self::None => 0,
            Self::Draw => 1,
            Self::Discard => 2,
            Self::KanAttempt => 3,
            Self::Nuki => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KanKind {
    Ankan = 1,
    Kakan = 2,
    Daiminkan = 3,
}

/// Complete live table state during MJAI round replay (absolute seat indexing).
#[derive(Debug, Clone)]
pub struct RoundState {
    pub is_3p: bool,
    pub east_only: bool,
    pub seats: usize,
    pub bakaze: usize, // 0=E, 1=S, 2=W, 3=N
    pub kyoku_0: usize, // 0-based round index (E1=0, S1=4 in 4P / 3 in 3P)
    pub dealer: usize,
    pub honba: usize,
    pub kyotaku: usize,
    pub live_wall: usize,
    pub first_cycle: bool,
    pub call_made: bool,
    pub interrupted: bool,
    pub deferred_dora: bool,
    pub indicators: Vec<usize>,
    pub indicator_aka_mask: u8,
    pub kan_dora_after_ev: Vec<usize>, // index in `pub_events` after which kan dora i+1 was revealed
    pub scores: [i32; 4],
    pub hands: [[u8; 34]; 4],
    pub hand_red: [u8; 4], // bit 0=5mr, 1=5pr, 2=5sr
    pub drawn_tile: [i32; 4],
    pub drawn_red: [bool; 4],
    pub melds: [Vec<Meld>; 4],
    pub nuki: [usize; 4],
    pub riichi: [u8; 4], // 0=none, 1=riichi, 2=double_riichi
    pub riichi_declared: [bool; 4],
    pub ippatsu: [bool; 4],
    pub before_first_discard: [bool; 4],
    pub furiten_temp: [bool; 4],
    pub riichi_safe_mask: [u64; 4],
    pub river_mask: [u64; 4],
    pub pub_events: Vec<PubEvent>,
    pub last_event: LastEventKind,
    pub last_event_abs_seat: i32,
    pub last_event_tile: i32,
    pub last_event_aka: bool,
    pub last_event_rinshan: bool,
    pub last_kan_kind: Option<KanKind>,
    pub next_tsumo_rinshan: bool,
    pub total_kans: usize,
}

impl RoundState {
    pub fn from_start_kyoku(ev: &MjaiEvent, is_3p: bool, east_only: bool) -> Self {
        let seats = if is_3p { 3 } else { 4 };
        let bakaze = match ev.bakaze.as_deref().unwrap_or("E") {
            "S" => 1,
            "W" => 2,
            "N" => 3,
            _ => 0,
        };
        let kyoku_1 = ev.kyoku.unwrap_or(1).max(1);
        let kyoku_0 = bakaze * seats + (kyoku_1 - 1);
        let dealer = ev.oya.unwrap_or((kyoku_1 - 1) % seats) % seats;
        let honba = ev.honba.unwrap_or(0);
        let kyotaku = ev.kyotaku.unwrap_or(0);
        let mut scores = [if is_3p { 35000 } else { 25000 }; 4];
        if let Some(sc) = &ev.scores {
            for s in 0..seats.min(sc.len()) {
                scores[s] = sc[s];
            }
        }
        let mut hands = [[0u8; 34]; 4];
        let mut hand_red = [0u8; 4];
        if let Some(tehais) = &ev.tehais {
            for s in 0..seats.min(tehais.len()) {
                for ts in &tehais[s] {
                    if let Some((k, r)) = parse_tile(ts) {
                        hands[s][k] += 1;
                        if r {
                            hand_red[s] |= red_suit_bit(k);
                        }
                    }
                }
            }
        }
        let mut indicators = Vec::new();
        let mut indicator_aka_mask = 0u8;
        if let Some(dm) = &ev.dora_marker {
            if let Some((k, r)) = parse_tile(dm) {
                indicators.push(k);
                if r {
                    indicator_aka_mask |= red_suit_bit(k);
                }
            }
        }

        Self {
            is_3p,
            east_only,
            seats,
            bakaze,
            kyoku_0,
            dealer,
            honba,
            kyotaku,
            live_wall: if is_3p { 55 } else { 70 },
            first_cycle: true,
            call_made: false,
            interrupted: false,
            deferred_dora: false,
            indicators,
            indicator_aka_mask,
            kan_dora_after_ev: Vec::new(),
            scores,
            hands,
            hand_red,
            drawn_tile: [-1; 4],
            drawn_red: [false; 4],
            melds: [Vec::new(), Vec::new(), Vec::new(), Vec::new()],
            nuki: [0; 4],
            riichi: [0; 4],
            riichi_declared: [false; 4],
            ippatsu: [false; 4],
            before_first_discard: [true; 4],
            furiten_temp: [false; 4],
            riichi_safe_mask: [0; 4],
            river_mask: [0; 4],
            pub_events: Vec::new(),
            last_event: LastEventKind::None,
            last_event_abs_seat: -1,
            last_event_tile: -1,
            last_event_aka: false,
            last_event_rinshan: false,
            last_kan_kind: None,
            next_tsumo_rinshan: false,
            total_kans: 0,
        }
    }

    pub fn round_wind_tile(&self) -> usize {
        TON + self.bakaze
    }

    pub fn seat_wind_tile(&self, abs_seat: usize) -> usize {
        TON + (abs_seat + self.seats - self.dealer) % self.seats
    }

    pub fn dora_weight(&self, kind: usize) -> i32 {
        let mut d = 0;
        for &ind in &self.indicators {
            if dora_next(ind, self.is_3p) == kind {
                d += 1;
            }
        }
        d
    }

    /// Apply one MJAI event (after `start_kyoku`) to advance the live state.
    pub fn apply_event(&mut self, ev: &MjaiEvent) {
        match ev.etype.as_str() {
            "tsumo" => {
                let a = ev.actor.unwrap_or(0);
                if a >= self.seats {
                    return;
                }
                if let Some((k, r)) = ev.pai.as_deref().and_then(parse_tile) {
                    self.hands[a][k] += 1;
                    if r {
                        self.hand_red[a] |= red_suit_bit(k);
                    }
                    self.drawn_tile[a] = k as i32;
                    self.drawn_red[a] = r;
                    self.last_event = LastEventKind::Draw;
                    self.last_event_abs_seat = a as i32;
                    self.last_event_tile = k as i32;
                    self.last_event_aka = r;
                    self.last_event_rinshan = self.next_tsumo_rinshan;
                    self.last_kan_kind = None;
                }
                self.next_tsumo_rinshan = false;
                self.live_wall = self.live_wall.saturating_sub(1);
                if self.riichi[a] == 0 {
                    self.furiten_temp[a] = false;
                }
            }
            "reach" => {
                let a = ev.actor.unwrap_or(0);
                if a < self.seats {
                    self.riichi_declared[a] = true;
                }
            }
            "reach_accepted" => {
                let a = ev.actor.unwrap_or(0);
                if a < self.seats {
                    self.riichi[a] = if !self.interrupted && self.before_first_discard[a] {
                        2
                    } else {
                        1
                    };
                    self.riichi_declared[a] = false;
                    self.ippatsu[a] = true;
                    self.scores[a] -= 1000;
                    self.kyotaku += 1;
                }
            }
            "dahai" => {
                let a = ev.actor.unwrap_or(0);
                if a >= self.seats {
                    return;
                }
                if let Some((k, r)) = ev.pai.as_deref().and_then(parse_tile) {
                    if self.hands[a][k] > 0 {
                        self.hands[a][k] -= 1;
                    }
                    if r {
                        self.hand_red[a] &= !red_suit_bit(k);
                    }
                    let tsumogiri = ev.tsumogiri.unwrap_or(false);
                    let is_riichi_decl = self.riichi_declared[a];
                    self.drawn_tile[a] = -1;
                    self.drawn_red[a] = false;
                    self.ippatsu[a] = false;
                    self.before_first_discard[a] = false;
                    if (0..self.seats).all(|s| !self.before_first_discard[s]) {
                        self.first_cycle = false;
                    }
                    self.river_mask[a] |= 1u64 << k;
                    for s in 0..self.seats {
                        if s != a && (self.riichi[s] > 0 || self.riichi_declared[s]) {
                            self.riichi_safe_mask[s] |= 1u64 << k;
                        }
                    }
                    self.pub_events.push(PubEvent {
                        kind: PubEventKind::Discard,
                        abs_author: a,
                        tile: k,
                        aka: r,
                        tsumogiri,
                        riichi: is_riichi_decl,
                        abs_called_by: -1,
                        meld: None,
                        link_ev: -1,
                    });
                    self.last_event = LastEventKind::Discard;
                    self.last_event_abs_seat = a as i32;
                    self.last_event_tile = k as i32;
                    self.last_event_aka = r;
                    self.last_event_rinshan = false;
                    self.last_kan_kind = None;
                }
            }
            "chi" | "pon" | "daiminkan" => {
                let a = ev.actor.unwrap_or(0);
                let target = ev.target.unwrap_or((a + self.seats - 1) % self.seats);
                if a >= self.seats {
                    return;
                }
                let (called_k, called_r) = ev.pai.as_deref().and_then(parse_tile).unwrap_or((0, false));
                let mut hand_used_red = false;
                let mut tiles_all = vec![called_k];
                if let Some(cons) = &ev.consumed {
                    for cs in cons {
                        if let Some((ck, cr)) = parse_tile(cs) {
                            if self.hands[a][ck] > 0 {
                                self.hands[a][ck] -= 1;
                            }
                            if cr {
                                self.hand_red[a] &= !red_suit_bit(ck);
                                hand_used_red = true;
                            }
                            tiles_all.push(ck);
                        }
                    }
                }
                let base = *tiles_all.iter().min().unwrap_or(&called_k);
                let mtype = match ev.etype.as_str() {
                    "chi" => MeldType::Chi,
                    "pon" => MeldType::Pon,
                    _ => MeldType::Daiminkan,
                };
                let aka = if called_r {
                    AkaSource::CalledTile
                } else if hand_used_red {
                    AkaSource::ConsumedHandTile
                } else {
                    AkaSource::None
                };
                let dist = (target + self.seats - a) % self.seats;
                let rel_source = if dist == 0 {
                    0
                } else if dist == 1 {
                    1
                } else if dist == self.seats - 1 {
                    3
                } else {
                    2
                };
                let meld = Meld {
                    mtype,
                    base,
                    called: called_k,
                    rel_source,
                    aka,
                };
                self.melds[a].push(meld);
                self.call_made = true;
                self.interrupted = true;
                for s in 0..self.seats {
                    self.ippatsu[s] = false;
                }
                let prev_idx = self.pub_events.len() as i32 - 1;
                if prev_idx >= 0 {
                    self.pub_events[prev_idx as usize].abs_called_by = a as i32;
                }
                let pkind = match mtype {
                    MeldType::Chi => PubEventKind::Chi,
                    MeldType::Pon => PubEventKind::Pon,
                    _ => PubEventKind::Daiminkan,
                };
                self.pub_events.push(PubEvent {
                    kind: pkind,
                    abs_author: a,
                    tile: base,
                    aka: false,
                    tsumogiri: false,
                    riichi: false,
                    abs_called_by: -1,
                    meld: Some(meld),
                    link_ev: prev_idx,
                });
                if mtype == MeldType::Daiminkan {
                    self.total_kans += 1;
                    self.next_tsumo_rinshan = true;
                    self.deferred_dora = true;
                    self.last_event = LastEventKind::KanAttempt;
                    self.last_event_abs_seat = a as i32;
                    self.last_event_tile = base as i32;
                    self.last_event_aka = false;
                    self.last_kan_kind = Some(KanKind::Daiminkan);
                } else {
                    self.last_event = LastEventKind::None;
                    self.last_event_abs_seat = -1;
                    self.last_event_tile = -1;
                    self.last_event_aka = false;
                    self.last_kan_kind = None;
                }
                self.drawn_tile[a] = -1;
                self.drawn_red[a] = false;
            }
            "ankan" => {
                let a = ev.actor.unwrap_or(0);
                if a >= self.seats {
                    return;
                }
                let mut base = 0;
                let mut used_red = false;
                if let Some(cons) = &ev.consumed {
                    for cs in cons {
                        if let Some((ck, cr)) = parse_tile(cs) {
                            base = ck;
                            if self.hands[a][ck] > 0 {
                                self.hands[a][ck] -= 1;
                            }
                            if cr {
                                self.hand_red[a] &= !red_suit_bit(ck);
                                used_red = true;
                            }
                        }
                    }
                }
                let meld = Meld {
                    mtype: MeldType::Ankan,
                    base,
                    called: base,
                    rel_source: 0,
                    aka: if used_red {
                        AkaSource::ConsumedHandTile
                    } else {
                        AkaSource::None
                    },
                };
                self.melds[a].push(meld);
                self.call_made = true;
                self.interrupted = true;
                for s in 0..self.seats {
                    self.ippatsu[s] = false;
                }
                self.total_kans += 1;
                self.next_tsumo_rinshan = true;
                self.pub_events.push(PubEvent {
                    kind: PubEventKind::Ankan,
                    abs_author: a,
                    tile: base,
                    aka: false,
                    tsumogiri: false,
                    riichi: false,
                    abs_called_by: -1,
                    meld: Some(meld),
                    link_ev: -1,
                });
                self.last_event = LastEventKind::KanAttempt;
                self.last_event_abs_seat = a as i32;
                self.last_event_tile = base as i32;
                self.last_event_aka = false;
                self.last_kan_kind = Some(KanKind::Ankan);
                self.drawn_tile[a] = -1;
                self.drawn_red[a] = false;
            }
            "kakan" => {
                let a = ev.actor.unwrap_or(0);
                if a >= self.seats {
                    return;
                }
                let (k, r) = ev.pai.as_deref().and_then(parse_tile).unwrap_or((0, false));
                if self.hands[a][k] > 0 {
                    self.hands[a][k] -= 1;
                }
                if r {
                    self.hand_red[a] &= !red_suit_bit(k);
                }
                let mut pon_ev_idx = -1i32;
                for (i, pe) in self.pub_events.iter().enumerate() {
                    if pe.kind == PubEventKind::Pon && pe.abs_author == a && pe.tile == k {
                        pon_ev_idx = i as i32;
                    }
                }
                let mut upgraded = Meld {
                    mtype: MeldType::Kakan,
                    base: k,
                    called: k,
                    rel_source: 1,
                    aka: if r { AkaSource::AddedKanTile } else { AkaSource::None },
                };
                for m in &mut self.melds[a] {
                    if m.mtype == MeldType::Pon && m.base == k {
                        m.mtype = MeldType::Kakan;
                        if r {
                            m.aka = AkaSource::AddedKanTile;
                        }
                        upgraded = *m;
                        break;
                    }
                }
                for s in 0..self.seats {
                    self.ippatsu[s] = false;
                }
                self.total_kans += 1;
                self.next_tsumo_rinshan = true;
                self.deferred_dora = true;
                self.pub_events.push(PubEvent {
                    kind: PubEventKind::Kakan,
                    abs_author: a,
                    tile: k,
                    aka: false,
                    tsumogiri: false,
                    riichi: false,
                    abs_called_by: -1,
                    meld: Some(upgraded),
                    link_ev: pon_ev_idx,
                });
                self.last_event = LastEventKind::KanAttempt;
                self.last_event_abs_seat = a as i32;
                self.last_event_tile = k as i32;
                self.last_event_aka = r;
                self.last_kan_kind = Some(KanKind::Kakan);
                self.drawn_tile[a] = -1;
                self.drawn_red[a] = false;
            }
            "kita" | "nukidora" => {
                let a = ev.actor.unwrap_or(0);
                if a >= self.seats {
                    return;
                }
                if self.hands[a][PEI] > 0 {
                    self.hands[a][PEI] -= 1;
                }
                self.nuki[a] += 1;
                self.interrupted = true;
                for s in 0..self.seats {
                    self.ippatsu[s] = false;
                }
                self.next_tsumo_rinshan = true;
                self.pub_events.push(PubEvent {
                    kind: PubEventKind::Nuki,
                    abs_author: a,
                    tile: PEI,
                    aka: false,
                    tsumogiri: false,
                    riichi: false,
                    abs_called_by: -1,
                    meld: None,
                    link_ev: -1,
                });
                self.last_event = LastEventKind::Nuki;
                self.last_event_abs_seat = a as i32;
                self.last_event_tile = PEI as i32;
                self.last_event_aka = false;
                self.last_kan_kind = None;
                self.drawn_tile[a] = -1;
                self.drawn_red[a] = false;
            }
            "dora" => {
                if let Some((k, r)) = ev.dora_marker.as_deref().and_then(parse_tile) {
                    if self.indicators.len() < 5 {
                        self.indicators.push(k);
                        if r {
                            self.indicator_aka_mask |= red_suit_bit(k);
                        }
                        let after = self.pub_events.len().saturating_sub(1);
                        self.kan_dora_after_ev.push(after);
                    }
                }
                self.deferred_dora = false;
            }
            _ => {}
        }
    }

    pub fn enumerate_turn_actions(&self, seat: usize, is_post_call: bool) -> Vec<LegalAction> {
        let mut actions = Vec::new();
        let hand = &self.hands[seat];
        let drawn = self.drawn_tile[seat];
        let drawn_red = self.drawn_red[seat];
        let in_riichi = self.riichi[seat] > 0;
        let menzen = self.melds[seat].iter().all(|m| !m.mtype.is_open());

        // 1. Tsumo agari (only on turn after draw, not post-call)
        if !is_post_call && drawn >= 0 {
            let mut h13 = *hand;
            h13[drawn as usize] = h13[drawn as usize].saturating_sub(1);
            let mut dora = self.count_hand_dora(seat);
            let _ = &mut dora;
            let ws = score_win(
                &h13,
                &self.melds[seat],
                drawn as usize,
                ScoreParams {
                    seat_wind: self.seat_wind_tile(seat),
                    round_wind: self.round_wind_tile(),
                    riichi: self.riichi[seat],
                    ippatsu: self.ippatsu[seat],
                    rinshan: self.last_event_rinshan,
                    haitei: self.live_wall == 0,
                    chankan: false,
                    tsumo: true,
                    dora_count: dora,
                },
            );
            if ws.base > 0 {
                actions.push(LegalAction {
                    atype: ActionType::TsumoAgari,
                    tile: drawn as usize,
                    base: 0,
                    selection: TileSelection::NotApplicable,
                });
            }
        }

        // 2. Discards (DAHAI)
        if in_riichi && drawn >= 0 {
            let k = drawn as usize;
            actions.push(LegalAction {
                atype: ActionType::Dahai,
                tile: k,
                base: 0,
                selection: TileSelection::discard(drawn_red, true),
            });
        } else {
            for k in 0..34 {
                let cnt = hand[k];
                if cnt == 0 {
                    continue;
                }
                let has_red = (self.hand_red[seat] & red_suit_bit(k)) != 0;
                let non_red_cnt = cnt - if has_red { 1 } else { 0 };
                let is_drawn = !is_post_call && drawn == k as i32;

                if is_drawn {
                    if drawn_red {
                        actions.push(LegalAction {
                            atype: ActionType::Dahai,
                            tile: k,
                            base: 0,
                            selection: TileSelection::TsumogiriAka,
                        });
                        if non_red_cnt > 0 {
                            actions.push(LegalAction {
                                atype: ActionType::Dahai,
                                tile: k,
                                base: 0,
                                selection: TileSelection::NonAka,
                            });
                        }
                    } else {
                        actions.push(LegalAction {
                            atype: ActionType::Dahai,
                            tile: k,
                            base: 0,
                            selection: TileSelection::Tsumogiri,
                        });
                        if non_red_cnt >= 2 {
                            actions.push(LegalAction {
                                atype: ActionType::Dahai,
                                tile: k,
                                base: 0,
                                selection: TileSelection::NonAka,
                            });
                        }
                        if has_red {
                            actions.push(LegalAction {
                                atype: ActionType::Dahai,
                                tile: k,
                                base: 0,
                                selection: TileSelection::Aka,
                            });
                        }
                    }
                } else {
                    if non_red_cnt > 0 {
                        actions.push(LegalAction {
                            atype: ActionType::Dahai,
                            tile: k,
                            base: 0,
                            selection: TileSelection::NonAka,
                        });
                    }
                    if has_red {
                        actions.push(LegalAction {
                            atype: ActionType::Dahai,
                            tile: k,
                            base: 0,
                            selection: TileSelection::Aka,
                        });
                    }
                }
            }
        }

        // 3. Riichi discards (if menzen, not in riichi, scores >= 1000, live_wall >= seats)
        if !is_post_call
            && menzen
            && !in_riichi
            && self.scores[seat] >= 1000
            && self.live_wall >= self.seats
        {
            let dahais: Vec<LegalAction> = actions
                .iter()
                .copied()
                .filter(|a| a.atype == ActionType::Dahai)
                .collect();
            for d in dahais {
                let mut h13 = *hand;
                h13[d.tile] -= 1;
                let (sh, _, _, _) = min_shanten(&h13, self.melds[seat].len());
                if sh == 0 {
                    actions.push(LegalAction {
                        atype: ActionType::RiichiDahai,
                        tile: d.tile,
                        base: 0,
                        selection: d.selection,
                    });
                }
            }
        }

        // 4. Ankan & Kakan (if live_wall > 0 and total_kans < 4)
        if !is_post_call && self.live_wall > 0 && self.total_kans < 4 {
            for k in 0..34 {
                if hand[k] == 4 && (!in_riichi || drawn == k as i32) {
                    if in_riichi {
                        // Riichi ankan must not change waits
                        let mut h13_before = *hand;
                        h13_before[k] -= 1;
                        let sh_b = analyze_shape(&h13_before, self.melds[seat].len(), !0u64, self.is_3p);
                        let mut h13_after = *hand;
                        h13_after[k] = 0;
                        let sh_a = analyze_shape(&h13_after, self.melds[seat].len() + 1, !0u64, self.is_3p);
                        if sh_b.waits != sh_a.waits || sh_a.waits == 0 {
                            continue;
                        }
                    }
                    actions.push(LegalAction {
                        atype: ActionType::Ankan,
                        tile: k,
                        base: 0,
                        selection: TileSelection::NotApplicable,
                    });
                }
            }
            if !in_riichi {
                for m in &self.melds[seat] {
                    if m.mtype == MeldType::Pon && hand[m.base] >= 1 {
                        actions.push(LegalAction {
                            atype: ActionType::Kakan,
                            tile: m.base,
                            base: 0,
                            selection: TileSelection::NotApplicable,
                        });
                    }
                }
            }
        }

        // 5. 3P Kita (Nuki)
        if !is_post_call && self.is_3p && self.live_wall > 0 && hand[PEI] > 0 {
            if !in_riichi || drawn == PEI as i32 {
                actions.push(LegalAction {
                    atype: ActionType::Nuki,
                    tile: PEI,
                    base: 0,
                    selection: TileSelection::NotApplicable,
                });
            }
        }

        // 6. Kyushu Kyuhai
        if !is_post_call && !self.interrupted && self.before_first_discard[seat] {
            let mut yaoc_kinds = 0;
            for k in 0..34 {
                if is_terminal_or_honor(k) && hand[k] > 0 {
                    yaoc_kinds += 1;
                }
            }
            if yaoc_kinds >= 9 {
                actions.push(LegalAction {
                    atype: ActionType::KyushuKyuhai,
                    tile: 0,
                    base: 0,
                    selection: TileSelection::NotApplicable,
                });
            }
        }

        actions
    }

    pub fn enumerate_response_actions(
        &self,
        seat: usize,
        from_seat: usize,
        tile: usize,
        is_red: bool,
        dkind: DecisionKind,
    ) -> Vec<LegalAction> {
        let mut actions = Vec::new();
        let hand = &self.hands[seat];
        let in_riichi = self.riichi[seat] > 0;

        // 1. Ron check (only if not furiten)
        let sh_now = analyze_shape(hand, self.melds[seat].len(), !0u64, self.is_3p);
        let is_wait = (sh_now.waits & (1u64 << tile)) != 0;
        let is_furiten =
            (sh_now.waits & self.river_mask[seat]) != 0 || self.furiten_temp[seat];
        if is_wait && !is_furiten {
            let mut dora = self.count_hand_dora(seat) + self.dora_weight(tile);
            if is_red {
                dora += 1;
            }
            let ws = score_win(
                hand,
                &self.melds[seat],
                tile,
                ScoreParams {
                    seat_wind: self.seat_wind_tile(seat),
                    round_wind: self.round_wind_tile(),
                    riichi: self.riichi[seat],
                    ippatsu: self.ippatsu[seat],
                    rinshan: false,
                    haitei: self.live_wall == 0 && dkind == DecisionKind::Response,
                    chankan: dkind == DecisionKind::Chankan,
                    tsumo: false,
                    dora_count: dora,
                },
            );
            if ws.base > 0 {
                actions.push(LegalAction {
                    atype: ActionType::RonAgari,
                    tile,
                    base: 0,
                    selection: TileSelection::NotApplicable,
                });
            }
        }

        // 2. Calls (only on regular discard when live_wall > 0 and not in riichi)
        if dkind == DecisionKind::Response && !in_riichi && self.live_wall > 0 {
            // Pon
            if hand[tile] >= 2 {
                let has_red = (self.hand_red[seat] & red_suit_bit(tile)) != 0;
                let non_red = hand[tile] - if has_red { 1 } else { 0 };
                if non_red >= 2 {
                    actions.push(LegalAction {
                        atype: ActionType::Pon,
                        tile,
                        base: tile,
                        selection: TileSelection::NonAka,
                    });
                }
                if has_red {
                    actions.push(LegalAction {
                        atype: ActionType::Pon,
                        tile,
                        base: tile,
                        selection: TileSelection::Aka,
                    });
                }
            }
            // Daiminkan
            if hand[tile] >= 3 && self.total_kans < 4 {
                actions.push(LegalAction {
                    atype: ActionType::Daiminkan,
                    tile,
                    base: tile,
                    selection: TileSelection::NotApplicable,
                });
            }
            // Chi (4P only, from kamicha)
            let is_kamicha = (from_seat + 1) % self.seats == seat;
            if !self.is_3p && is_kamicha && tile < 27 {
                let suit = tile / 9;
                let n = tile % 9;
                for offset in 0..3usize {
                    if n < offset || n + 2 - offset >= 9 {
                        continue;
                    }
                    let base = suit * 9 + (n - offset);
                    let mut ok = true;
                    let mut red_avail = false;
                    let mut non_red_avail = true;
                    for k in base..base + 3 {
                        if k == tile {
                            continue;
                        }
                        if hand[k] == 0 {
                            ok = false;
                            break;
                        }
                        if (self.hand_red[seat] & red_suit_bit(k)) != 0 {
                            red_avail = true;
                            if hand[k] == 1 {
                                non_red_avail = false;
                            }
                        }
                    }
                    if !ok {
                        continue;
                    }
                    if non_red_avail {
                        actions.push(LegalAction {
                            atype: ActionType::Chi,
                            tile,
                            base,
                            selection: TileSelection::NonAka,
                        });
                    }
                    if red_avail {
                        actions.push(LegalAction {
                            atype: ActionType::Chi,
                            tile,
                            base,
                            selection: TileSelection::Aka,
                        });
                    }
                }
            }
        }

        if !actions.is_empty() {
            actions.push(LegalAction {
                atype: ActionType::Pass,
                tile: 0,
                base: 0,
                selection: TileSelection::NotApplicable,
            });
        }
        actions
    }

    pub fn count_hand_dora(&self, seat: usize) -> i32 {
        let mut d = 0;
        for k in 0..34 {
            if self.hands[seat][k] > 0 {
                d += self.hands[seat][k] as i32 * self.dora_weight(k);
            }
        }
        d += self.hand_red[seat].count_ones() as i32;
        for m in &self.melds[seat] {
            for k in m.tiles() {
                d += self.dora_weight(k);
            }
            if m.has_red() {
                d += 1;
            }
        }
        if self.is_3p {
            d += self.nuki[seat] as i32 * (1 + self.dora_weight(PEI));
        }
        d
    }
}

// =========================================================================
// Suit Canonicalizer & Tokenizer -> SingleRowInputs
// =========================================================================

pub fn build_single_row_inputs(
    st: &RoundState,
    layout: &FormatLayout,
    observer: usize,
    dkind: DecisionKind,
    legal_actions: &[LegalAction],
) -> SingleRowInputs {
    let is_3p = st.is_3p;
    let is_v4 = layout.is_v4;
    let seats = st.seats;
    let tiles = layout.tiles;
    let fixed = layout.fixed_tokens;
    let kinds_list = crate::model::tile_kinds_for(is_3p);

    let to_rel = |abs: usize| -> usize { (abs + seats - observer) % seats };
    let to_abs = |rel: usize| -> usize { (observer + rel) % seats };

    // 1. Tile counts (hand, visible, unseen, unseen_red)
    let mut visible = [0u8; 34];
    let mut visible_red = st.indicator_aka_mask;
    for &ind in &st.indicators {
        visible[ind] += 1;
    }
    for pe in &st.pub_events {
        match pe.kind {
            PubEventKind::Discard => {
                visible[pe.tile] += 1;
                if pe.aka {
                    visible_red |= red_suit_bit(pe.tile);
                }
            }
            PubEventKind::Chi => {
                if let Some(m) = pe.meld {
                    for k in m.tiles() {
                        if k != m.called {
                            visible[k] += 1;
                        }
                    }
                    if m.aka == AkaSource::ConsumedHandTile {
                        visible_red |= red_suit_bit(m.base)
                            | red_suit_bit(m.base + 1)
                            | red_suit_bit(m.base + 2);
                    }
                }
            }
            PubEventKind::Pon => {
                visible[pe.tile] += 2;
                if let Some(m) = pe.meld {
                    if m.aka == AkaSource::ConsumedHandTile {
                        visible_red |= red_suit_bit(pe.tile);
                    }
                }
            }
            PubEventKind::Daiminkan => {
                visible[pe.tile] += 3;
                if is_red_kind(pe.tile, is_3p) {
                    visible_red |= red_suit_bit(pe.tile);
                }
            }
            PubEventKind::Ankan => {
                visible[pe.tile] += 4;
                if is_red_kind(pe.tile, is_3p) {
                    visible_red |= red_suit_bit(pe.tile);
                }
            }
            PubEventKind::Kakan => {
                visible[pe.tile] += 1;
                if let Some(m) = pe.meld {
                    if m.aka == AkaSource::AddedKanTile {
                        visible_red |= red_suit_bit(pe.tile);
                    }
                }
            }
            PubEventKind::Nuki => {
                visible[PEI] += 1;
            }
        }
    }
    let mut unseen = [0u8; 34];
    let mut total_unseen = 0usize;
    for &k in &kinds_list {
        let u = 4i32 - (visible[k] as i32) - (st.hands[observer][k] as i32);
        unseen[k] = u.clamp(0, 4) as u8;
        total_unseen += unseen[k] as usize;
    }
    let all_reds: u8 = if is_3p { 0b110 } else { 0b111 };
    let unseen_red_suit = all_reds & !(visible_red | st.hand_red[observer]);
    let mut unseen_red_mask = 0u64;
    if (unseen_red_suit & 1) != 0 {
        unseen_red_mask |= 1u64 << 4;
    }
    if (unseen_red_suit & 2) != 0 {
        unseen_red_mask |= 1u64 << 13;
    }
    if (unseen_red_suit & 4) != 0 {
        unseen_red_mask |= 1u64 << 22;
    }

    // 2. SuitCanonicalizer
    let mut hand_key = [0u64; 3];
    for s in 0..3 {
        let mut total = 0u64;
        let mut counts_bits = 0u64;
        for n in 0..9 {
            let c = st.hands[observer][s * 9 + n] as u64;
            total += c;
            counts_bits = (counts_bits << 3) | c;
        }
        let aka = ((st.hand_red[observer] >> s) & 1) as u64;
        hand_key[s] = (total << 28) | (counts_bits << 1) | aka;
    }
    let mut first_meld = [usize::MAX; 3];
    let mut first_ev = [usize::MAX; 3];
    for (ei, pe) in st.pub_events.iter().enumerate() {
        if pe.tile < 27 {
            let s = pe.tile / 9;
            first_ev[s] = first_ev[s].min(ei);
            if pe.kind != PubEventKind::Discard {
                first_meld[s] = first_meld[s].min(ei);
            }
        }
    }
    let mut ind_key = [0u64; 3];
    for (idx, &ind) in st.indicators.iter().enumerate() {
        if ind < 27 {
            let s = ind / 9;
            let code = (1u64 << 4) | ((ind % 9) as u64);
            ind_key[s] |= code << (5 * (4 - idx) + 1);
        }
    }
    for s in 0..3 {
        if ((st.indicator_aka_mask >> s) & 1) != 0 {
            ind_key[s] |= 1;
        }
    }
    let movable: &[usize] = if is_3p { &[1, 2] } else { &[0, 1, 2] };
    let mut order: Vec<usize> = movable.to_vec();
    order.sort_by(|&a, &b| {
        hand_key[b]
            .cmp(&hand_key[a])
            .then_with(|| first_meld[a].cmp(&first_meld[b]))
            .then_with(|| ind_key[b].cmp(&ind_key[a]))
            .then_with(|| first_ev[a].cmp(&first_ev[b]))
            .then_with(|| a.cmp(&b))
    });
    let mut canon_suit = [0usize, 1, 2];
    for (pos, &s) in order.iter().enumerate() {
        canon_suit[s] = movable[pos];
    }

    let mut canonical_tile_of = [-1i8; 34];
    let mut physical_of = vec![0usize; tiles];
    for &phys in &kinds_list {
        let mapped = if phys < 27 {
            canon_suit[phys / 9] * 9 + (phys % 9)
        } else {
            phys
        };
        let tok = kinds_list.iter().position(|&x| x == mapped).unwrap();
        canonical_tile_of[phys] = tok as i8;
        physical_of[tok] = phys;
    }
    let tok_of = |phys: i32| -> u8 {
        if phys < 0 {
            0
        } else {
            (canonical_tile_of[phys as usize] + 1) as u8
        }
    };
    let ev_tile_of = |phys: i32| -> u8 {
        if phys < 0 {
            0
        } else if is_v4 {
            (phys + 1) as u8
        } else {
            tok_of(phys)
        }
    };

    // 3. Interleave kan dora indicators into public event timeline (`EventTable.java`)
    #[derive(Clone, Copy)]
    enum TimelineItem {
        Event(usize),
        KanDora(usize), // index in st.indicators (>= 1)
    }
    let mut timeline: Vec<TimelineItem> = Vec::with_capacity(st.pub_events.len() + 4);
    let mut ev_pos = vec![0usize; st.pub_events.len()];
    let mut kan_ev_indices = Vec::new();
    let mut next_kd = 0usize;
    for (ei, pe) in st.pub_events.iter().enumerate() {
        if matches!(pe.kind, PubEventKind::Daiminkan | PubEventKind::Ankan | PubEventKind::Kakan) {
            kan_ev_indices.push(ei);
        }
        ev_pos[ei] = timeline.len();
        timeline.push(TimelineItem::Event(ei));
        while next_kd < st.kan_dora_after_ev.len() && st.kan_dora_after_ev[next_kd] == ei {
            if next_kd + 1 < st.indicators.len() {
                timeline.push(TimelineItem::KanDora(next_kd + 1));
            }
            next_kd += 1;
        }
    }
    let num_pub = timeline.len();

    // Per relative seat discard count, last discard position, riichi decl position, nagashi
    let mut seat_discards = [0usize; 4];
    let mut seat_last_disc_pos = [-1i32; 4];
    let mut seat_riichi_pos = [-1i32; 4];
    let mut seat_riichi_ev = [-1i32; 4];
    let mut seat_nagashi = [true; 4];
    let mut ev_disc_idx = vec![-1i32; st.pub_events.len()];
    for (ei, pe) in st.pub_events.iter().enumerate() {
        let rel = to_rel(pe.abs_author);
        if pe.kind == PubEventKind::Discard {
            ev_disc_idx[ei] = seat_discards[rel] as i32;
            seat_discards[rel] += 1;
            seat_last_disc_pos[rel] = ev_pos[ei] as i32;
            if pe.riichi && seat_riichi_pos[rel] < 0 {
                seat_riichi_pos[rel] = ev_pos[ei] as i32;
                seat_riichi_ev[rel] = ei as i32;
            }
            if pe.abs_called_by >= 0 || !is_terminal_or_honor(pe.tile) {
                seat_nagashi[rel] = false;
            }
        }
    }

    // 4. TileSafety (genbutsu, afterRiichi, thisCycle) per relative seat
    let mut this_cycle = [0u64; 4];
    let mut later = 0u64;
    let mut rem_mask = (1u32 << seats) - 1;
    for pe in st.pub_events.iter().rev() {
        if pe.kind != PubEventKind::Discard {
            continue;
        }
        let rel = to_rel(pe.abs_author);
        let bit = 1u32 << rel;
        if (rem_mask & bit) != 0 {
            this_cycle[rel] = later;
            rem_mask ^= bit;
        }
        later |= 1u64 << pe.tile;
    }
    for s in 0..seats {
        if (rem_mask & (1u32 << s)) != 0 {
            this_cycle[s] = later;
        }
    }
    let safety_grade = |rel_seat: usize, phys_tile: usize| -> u8 {
        let abs = to_abs(rel_seat);
        let bit = 1u64 << phys_tile;
        if (st.river_mask[abs] & bit) != 0 {
            1 // GENBUTSU
        } else if (st.riichi_safe_mask[abs] & bit) != 0 {
            2 // PASSED_AFTER_RIICHI
        } else if (this_cycle[rel_seat] & bit) != 0 {
            3 // PASSED_THIS_CYCLE
        } else {
            0
        }
    };

    // 5. Current hand shape (for 13-tile response decisions)
    let eff_tiles: usize = st.hands[observer].iter().map(|&x| x as usize).sum::<usize>()
        + st.melds[observer].len() * 3;
    let is_thirteen = eff_tiles == 13;
    let (cur_waits, cur_ukeire) = if is_thirteen {
        let poss = possible_draws_mask(&st.hands[observer], &st.melds[observer], st.nuki[observer]);
        let sh = analyze_shape(&st.hands[observer], st.melds[observer].len(), poss, is_3p);
        (sh.waits, sh.ukeire)
    } else {
        (0u64, 0u64)
    };

    // 6. Round token (`round_cat`, `round_scalar`)
    let model_kyoku = if st.east_only {
        (st.kyoku_0 + seats).min(if is_3p { 8 } else { 11 })
    } else {
        st.kyoku_0.min(if is_3p { 8 } else { 11 })
    };
    let ahead = match dkind {
        DecisionKind::Turn | DecisionKind::PostCallDahai => seats,
        _ => {
            let last_rel = if st.last_event_abs_seat >= 0 {
                to_rel(st.last_event_abs_seat as usize)
            } else {
                0
            };
            (seats - last_rel) % seats
        }
    };
    let mut wall_for_draws = st.live_wall;
    if matches!(dkind, DecisionKind::Chankan | DecisionKind::NukiResponse) {
        wall_for_draws = wall_for_draws.saturating_sub(1);
    }
    let draws_left = if wall_for_draws < ahead {
        0
    } else {
        (wall_for_draws - ahead) / seats + 1
    };
    let last_round = if st.east_only { seats - 1 } else { 2 * seats - 1 };
    let final_round = if st.east_only { 2 * seats - 1 } else { 3 * seats - 1 };
    let target_pts = if is_3p { 40_000 } else { 30_000 };
    let top_score = (0..seats).map(|s| st.scores[s]).max().unwrap_or(0);
    let west_possible = st.kyoku_0 >= last_round && st.kyoku_0 < final_round && top_score < target_pts;

    let furiten_disc = (cur_waits & st.river_mask[observer]) != 0;
    let furiten_tmp = st.furiten_temp[observer] && st.riichi[observer] == 0;
    let furiten_rii = st.furiten_temp[observer] && st.riichi[observer] > 0;
    let last_ev_rel_seat = if st.last_event_abs_seat >= 0 {
        (to_rel(st.last_event_abs_seat as usize) + 1) as u8
    } else {
        0
    };

    let round_cat = vec![
        (dkind as u8) + 1,
        (st.bakaze as u8) + 1,
        (model_kyoku as u8) + 1,
        st.honba.min(16) as u8,
        st.kyotaku.min(16) as u8,
        draws_left.min(if is_3p { 19 } else { 18 }) as u8,
        st.total_kans.min(4) as u8,
        u8::from(st.live_wall == 0),
        u8::from(st.first_cycle),
        u8::from(st.call_made),
        u8::from(west_possible),
        u8::from(furiten_disc),
        u8::from(furiten_tmp),
        u8::from(furiten_rii),
        st.last_event.vocab_id(),
        last_ev_rel_seat,
        tok_of(st.last_event_tile),
        u8::from(st.last_event_aka),
        u8::from(st.last_event_rinshan),
        st.last_kan_kind.map(|k| k as u8).unwrap_or(0),
        u8::from(st.deferred_dora),
    ];
    let round_scalar = vec![round_bf16(
        st.live_wall as f32 / (if is_3p { 55.0 } else { 70.0 }),
    )];

    // 7. Seat tokens (`seat_cat`, `seat_scalar`)
    let ranks = placement_ranks(&st.scores[..seats]);
    let mut seat_cat = Vec::with_capacity(seats * layout.seat.width);
    let mut seat_scalar = Vec::with_capacity(seats * 2);

    for rel in 0..seats {
        let abs = to_abs(rel);
        let wind_ord = (abs + seats - st.dealer) % seats;
        let open_melds = st.melds[abs].iter().filter(|m| m.mtype.is_open()).count();
        let kans = st.melds[abs].iter().filter(|m| m.mtype.is_kan()).count();

        // Open meld facts
        let seat_wind_tile = TON + wind_ord;
        let round_wind_tile = st.round_wind_tile();
        let mut open_yakuhai_han = 0usize;
        let mut open_dora = 0usize;
        let mut suits_bits = 0u8;
        let mut has_honors = false;
        let mut all_simples = true;
        let mut no_chi = true;
        for m in &st.melds[abs] {
            if (m.kinds_mask() & TERMS_HONORS_MASK) != 0 {
                all_simples = false;
            }
            if m.mtype == MeldType::Chi {
                no_chi = false;
            } else {
                open_yakuhai_han += yakuhai_han(m.base, seat_wind_tile, round_wind_tile);
            }
            if m.base < 27 {
                suits_bits |= 1 << (m.base / 9);
            } else {
                has_honors = true;
            }
            for k in m.tiles() {
                open_dora += st.dora_weight(k) as usize;
            }
            if m.has_red() {
                open_dora += 1;
            }
        }
        let open_suit_id: u8 = if st.melds[abs].is_empty() || suits_bits.count_ones() > 1 {
            0
        } else if suits_bits == 0 && has_honors {
            4 // HONORS (both 4P & 3P!)
        } else {
            let phys_suit = suits_bits.trailing_zeros() as usize;
            let cs = canon_suit[phys_suit];
            if !is_3p {
                (cs + 1) as u8 // FIRST=1, SECOND=2, THIRD=3
            } else {
                match cs {
                    0 => 3, // MANZU=3
                    1 => 1, // FIRST=1
                    _ => 2, // SECOND=2
                }
            }
        };

        seat_cat.push((rel + 1) as u8);
        seat_cat.push((wind_ord + 1) as u8);
        seat_cat.push((ranks[abs] + 1) as u8);
        seat_cat.push(st.riichi[abs] + 1);
        seat_cat.push(u8::from(st.ippatsu[abs]));
        seat_cat.push(u8::from(open_melds == 0));
        seat_cat.push(u8::from(st.before_first_discard[abs]));
        seat_cat.push(st.melds[abs].len().min(4) as u8);
        seat_cat.push(kans.min(4) as u8);
        if is_3p {
            seat_cat.push(st.nuki[abs].min(4) as u8);
        }
        seat_cat.push(seat_discards[rel].min(if is_3p { 67 } else { 86 }) as u8);
        if !is_v4 {
            seat_cat.push(open_yakuhai_han.min(5) as u8);
            seat_cat.push(open_suit_id);
            seat_cat.push(u8::from(!st.melds[abs].is_empty() && all_simples));
            if !is_3p {
                seat_cat.push(u8::from(!st.melds[abs].is_empty() && no_chi));
            }
            seat_cat.push(open_dora.min(if is_3p { 26 } else { 23 }) as u8);
        }
        seat_cat.push(u8::from(seat_nagashi[rel]));

        // 5 ScoreLadder pass grades (0 for self)
        if rel == 0 {
            seat_cat.extend_from_slice(&[0, 0, 0, 0, 0]);
        } else {
            seat_cat.push(pass_grade_id(st, observer, abs, true, true, true));
            seat_cat.push(pass_grade_id(st, observer, abs, true, true, false));
            seat_cat.push(pass_grade_id(st, observer, abs, true, false, true));
            seat_cat.push(pass_grade_id(st, abs, observer, false, true, true));
            seat_cat.push(pass_grade_id(st, abs, observer, false, false, true));
        }

        seat_scalar.push(round_bf16(st.scores[abs] as f32 / 100_000.0));
        seat_scalar.push(round_bf16((st.scores[abs] - st.scores[observer]) as f32 / 10_000.0));
    }

    // V4 ReadingFacts: passed_since_change[opp] for opp in 1..seats
    let mut passed_since_change = [0u64; 4];
    if is_v4 {
        let mut disc_by_rel = [0u64; 4];
        let mut rem = (1u32 << seats) - 2;
        for pe in st.pub_events.iter().rev() {
            if rem == 0 {
                break;
            }
            let rel = to_rel(pe.abs_author);
            let is_disc = pe.kind == PubEventKind::Discard;
            if ((rem >> rel) & 1) != 0 && !(is_disc && pe.tsumogiri) {
                let mut m = 0u64;
                for o in 0..seats {
                    if o != rel {
                        m |= disc_by_rel[o];
                    }
                }
                passed_since_change[rel] = m;
                rem ^= 1 << rel;
            }
            if is_disc {
                disc_by_rel[rel] |= 1u64 << pe.tile;
            }
        }
        for rel in 1..seats {
            if ((rem >> rel) & 1) != 0 {
                let mut m = 0u64;
                for o in 0..seats {
                    if o != rel {
                        m |= disc_by_rel[o];
                    }
                }
                passed_since_change[rel] = m;
            }
        }
    }

    // V4 per-seat meld bitmasks per physical tile (chi=bit0, pon=bit1, kan=bit2)
    let mut seat_meld_chi = [0u64; 4];
    let mut seat_meld_pon = [0u64; 4];
    let mut seat_meld_kan = [0u64; 4];
    if is_v4 {
        for rel in 0..seats {
            let abs = to_abs(rel);
            for m in &st.melds[abs] {
                match m.mtype {
                    MeldType::Chi => seat_meld_chi[rel] |= m.kinds_mask(),
                    MeldType::Pon => seat_meld_pon[rel] |= m.kinds_mask(),
                    MeldType::Ankan | MeldType::Daiminkan | MeldType::Kakan => {
                        seat_meld_kan[rel] |= m.kinds_mask();
                    }
                }
            }
        }
    }

    // 8. Tile tokens (`tile_cat`) + V4 BoardFacts
    let mut tile_cat = Vec::with_capacity(tiles * layout.tile.width);
    let mut v4_board_facts = if is_v4 {
        Vec::with_capacity(tiles * 23)
    } else {
        Vec::new()
    };
    let mut tile_own_river = vec![0u8; tiles];
    let mut tile_dora_vals = vec![0u8; tiles];
    for t in 0..tiles {
        let phys = physical_of[t];
        let bit = 1u64 << phys;
        let hand_cnt = st.hands[observer][phys].min(4);
        let hand_aka = (st.hand_red[observer] & red_suit_bit(phys)) != 0;
        let is_drawn = st.drawn_tile[observer] == phys as i32;
        let dora = (st.dora_weight(phys) + if is_3p && phys == PEI { 1 } else { 0 })
            .clamp(0, if is_3p { 5 } else { 4 }) as u8;
        let own_riv = u8::from((st.river_mask[observer] & bit) != 0);
        tile_own_river[t] = own_riv;
        tile_dora_vals[t] = dora;
        if !is_v4 {
            tile_cat.push((t + 1) as u8);
        }
        tile_cat.push(hand_cnt);
        tile_cat.push(u8::from(hand_aka));
        tile_cat.push(u8::from(is_drawn));
        tile_cat.push(visible[phys].min(4));
        tile_cat.push(unseen[phys].min(4));
        tile_cat.push(dora);
        tile_cat.push(u8::from((unseen_red_mask & bit) != 0));
        tile_cat.push(own_riv);
        for opp in 1..seats {
            tile_cat.push(safety_grade(opp, phys));
        }
        for rel in 0..seats {
            let sw = st.seat_wind_tile(to_abs(rel));
            tile_cat.push(yakuhai_han(phys, sw, st.round_wind_tile()) as u8);
        }
        tile_cat.push(u8::from((cur_waits & bit) != 0));
        tile_cat.push(u8::from((cur_ukeire & bit) != 0));

        if is_v4 {
            let rank_id = if t < 27 { ((t % 9) + 1) as u8 } else { 0 };
            let suit_id = if t < 9 {
                1
            } else if t < 18 {
                2
            } else if t < 27 {
                3
            } else if t < 31 {
                4
            } else {
                5
            };
            let honor_id = if t >= 27 { (t - 27 + 1) as u8 } else { 0 };
            let is_green = matches!(phys, 19 | 20 | 21 | 23 | 25 | 32);
            tile_cat.push(rank_id);
            tile_cat.push(suit_id);
            tile_cat.push(honor_id);
            let mut meld_vals = [0u8; 4];
            for rel in 0..seats {
                let v = (((seat_meld_chi[rel] >> phys) & 1)
                    | (((seat_meld_pon[rel] >> phys) & 1) << 1)
                    | (((seat_meld_kan[rel] >> phys) & 1) << 2)) as u8;
                meld_vals[rel] = v;
                tile_cat.push(v);
            }
            tile_cat.push(u8::from(is_green));
            for opp in 1..seats {
                tile_cat.push(u8::from((passed_since_change[opp] & bit) != 0));
            }
            // 13 DISCARD_* fields (cols 28..40), populated during transition loop
            tile_cat.extend_from_slice(&[0u8; 13]);

            // BoardFacts (23 floats per tile for 4P)
            for n in 1..=4u8 {
                v4_board_facts.push(if hand_cnt >= n { 1.0 } else { 0.0 });
            }
            let uns = unseen[phys].min(4);
            for n in 1..=4u8 {
                v4_board_facts.push(if uns >= n { 1.0 } else { 0.0 });
            }
            v4_board_facts.push((dora as f32) / 4.0);
            v4_board_facts.push(if hand_aka { 1.0 } else { 0.0 });
            v4_board_facts.push(if is_green { 1.0 } else { 0.0 });
            for rel in 0..seats {
                let mv = meld_vals[rel];
                v4_board_facts.push(if (mv & 1) != 0 { 1.0 } else { 0.0 });
                v4_board_facts.push(if (mv & 2) != 0 { 1.0 } else { 0.0 });
                v4_board_facts.push(if (mv & 4) != 0 { 1.0 } else { 0.0 });
            }
        }
    }

    // 9. Event tokens (`event_cat`, `event_scalar`)
    let ev_cap = if is_v4 {
        128.0f32
    } else if is_3p {
        87.0f32
    } else {
        110.0f32
    };
    let mut event_cat = Vec::with_capacity(num_pub * layout.event.width);
    let mut event_scalar = Vec::with_capacity(num_pub);
    for (p, item) in timeline.iter().enumerate() {
        match *item {
            TimelineItem::KanDora(ind_idx) => {
                let ind_tile = st.indicators[ind_idx];
                event_cat.push(7); // DORA_INDICATOR = 7 in both 4P & 3P
                event_cat.push(0); // AUTHOR
                event_cat.push(ev_tile_of(ind_tile as i32));
                event_cat.push(0); // AKA
                event_cat.push(0); // TSUMOGIRI
                event_cat.push(0); // RIICHI_DECLARATION
                event_cat.push(0); // CALLED_BY
                event_cat.push(0); // CALLED_TILE
                event_cat.push(0); // SOURCE
                event_cat.push(0); // AKA_SOURCE
                event_cat.push(0); // DISCARD_INDEX
                event_cat.push(0); // AUTHOR_IN_RIICHI
            }
            TimelineItem::Event(ei) => {
                let pe = &st.pub_events[ei];
                let rel_author = to_rel(pe.abs_author);
                let is_riichi_decl = seat_riichi_pos[rel_author] == p as i32;
                let called_by_id = if is_v4 {
                    if let Some(m) = pe.meld {
                        if m.mtype != MeldType::Ankan && m.mtype != MeldType::Kakan {
                            (rel_author + 1) as u8
                        } else {
                            0
                        }
                    } else {
                        0
                    }
                } else if pe.abs_called_by >= 0 {
                    (to_rel(pe.abs_called_by as usize) + 1) as u8
                } else {
                    0
                };
                let (called_tile_id, src_id, aka_src_id) = if let Some(m) = pe.meld {
                    let src_rel = if m.rel_source == 0 {
                        0
                    } else {
                        let dist = match m.rel_source {
                            1 => 1,
                            2 => 2,
                            _ => seats - 1,
                        };
                        ((rel_author + dist) % seats + 1) as u8
                    };
                    (ev_tile_of(m.called as i32), src_rel, (m.aka as u8) + 1)
                } else {
                    (0, 0, 0)
                };
                let disc_idx_id = if ev_disc_idx[ei] >= 0 {
                    (ev_disc_idx[ei] as u8) + 1
                } else {
                    0
                };
                let author_in_riichi =
                    seat_riichi_ev[rel_author] >= 0 && seat_riichi_ev[rel_author] < ei as i32;

                event_cat.push(pe.kind.vocab_id(is_3p));
                event_cat.push((rel_author + 1) as u8);
                event_cat.push(ev_tile_of(pe.tile as i32));
                event_cat.push(u8::from(pe.aka));
                event_cat.push(u8::from(pe.tsumogiri));
                event_cat.push(u8::from(is_riichi_decl));
                event_cat.push(called_by_id);
                event_cat.push(called_tile_id);
                event_cat.push(src_id);
                event_cat.push(aka_src_id);
                event_cat.push(disc_idx_id);
                event_cat.push(u8::from(author_in_riichi));
            }
        }
        let age = if is_v4 {
            p as f32
        } else {
            (num_pub - 1 - p) as f32
        };
        event_scalar.push(round_bf16(age / ev_cap));
    }

    // 10. Relation attributes (`relation`: [(fixed + num_pub) * rel_width])
    let rw = layout.rel_width;
    let mut relation = vec![0u8; (fixed + num_pub) * rw];
    // Round token (0): EVENT = num_pub + 1 (ids)
    relation[layout.rel_col_event] = (num_pub + 1).min(255) as u8;
    // Seat tokens (1..1+seats)
    for rel in 0..seats {
        let base = (1 + rel) * rw;
        relation[base + layout.rel_col_owner] = (rel + 1) as u8;
        if seat_riichi_pos[rel] >= 0 {
            relation[base + layout.rel_col_riichi] = (seat_riichi_pos[rel] as u8) + 1;
        }
        if seat_last_disc_pos[rel] >= 0 {
            relation[base + layout.rel_col_last_discard] = (seat_last_disc_pos[rel] as u8) + 1;
        }
    }
    // Tile tokens (1+seats..fixed)
    for t in 0..tiles {
        let base = (1 + seats + t) * rw;
        let phys = physical_of[t];
        relation[base + layout.rel_col_tile] = ev_tile_of(phys as i32);
        for opp in 1..seats {
            relation[base + layout.rel_col_safety + (opp - 1)] = safety_grade(opp, phys);
        }
    }
    // Event tokens (fixed..fixed+num_pub)
    let mut running_last_disc = [0u8; 4];
    for (p, item) in timeline.iter().enumerate() {
        let base = (fixed + p) * rw;
        relation[base + layout.rel_col_event] = (p + 1) as u8;
        match *item {
            TimelineItem::KanDora(ind_idx) => {
                relation[base + layout.rel_col_tile] = ev_tile_of(st.indicators[ind_idx] as i32);
                let kd_k = ind_idx - 1;
                if kd_k < kan_ev_indices.len() {
                    let link_pos = ev_pos[kan_ev_indices[kd_k]];
                    relation[base + layout.rel_col_link] = (link_pos + 1) as u8;
                }
            }
            TimelineItem::Event(ei) => {
                let pe = &st.pub_events[ei];
                let rel_author = to_rel(pe.abs_author);
                relation[base + layout.rel_col_tile] = ev_tile_of(pe.tile as i32);
                relation[base + layout.rel_col_owner] = (rel_author + 1) as u8;
                if pe.kind == PubEventKind::Discard {
                    running_last_disc[rel_author] = (p + 1) as u8;
                }
                if is_v4 {
                    relation[base + layout.rel_col_last_discard] = running_last_disc[rel_author];
                    if seat_riichi_ev[rel_author] >= 0 && seat_riichi_ev[rel_author] <= ei as i32 {
                        relation[base + layout.rel_col_riichi] =
                            (seat_riichi_pos[rel_author] as u8) + 1;
                    }
                } else {
                    if seat_riichi_pos[rel_author] >= 0 {
                        relation[base + layout.rel_col_riichi] =
                            (seat_riichi_pos[rel_author] as u8) + 1;
                    }
                    if seat_last_disc_pos[rel_author] >= 0 {
                        relation[base + layout.rel_col_last_discard] =
                            (seat_last_disc_pos[rel_author] as u8) + 1;
                    }
                }
                if pe.link_ev >= 0 {
                    let lp = ev_pos[pe.link_ev as usize];
                    relation[base + layout.rel_col_link] = (lp + 1) as u8;
                }
            }
        }
    }

    // 11. Transitions & Actions
    let pass_idx = legal_actions
        .iter()
        .position(|a| a.atype == ActionType::Pass)
        .map(|i| i as i32)
        .unwrap_or(-1);
    let is_response = matches!(
        dkind,
        DecisionKind::Response | DecisionKind::Chankan | DecisionKind::NukiResponse
    );
    let wait_offered = is_response
        && st.last_event_tile >= 0
        && (cur_waits & (1u64 << (st.last_event_tile as usize))) != 0;

    let action_exact_w = if is_3p { 9 } else { 10 };
    let mut trans_cat = Vec::new();
    let mut trans_scalar = Vec::new();
    let mut trans_code = Vec::new();
    let mut discard_exact = Vec::new();
    let mut action_exact = vec![0.0f32; legal_actions.len() * action_exact_w];
    let mut action_meta = Vec::with_capacity(legal_actions.len());

    // Precompute hand base codes for each tile token
    let tile_code_first = 1 + seats * 2;
    let encode_tile_code = |after_cnt: u8, ukeire: bool, wait_cls: u8, discarded: bool| -> u8 {
        (tile_code_first
            + (after_cnt.min(4) as usize) * 20
            + (if ukeire { 10 } else { 0 })
            + (wait_cls as usize) * 2
            + (if discarded { 1 } else { 0 })) as u8
    };
    let hand_codes: Vec<u8> = (0..tiles)
        .map(|t| encode_tile_code(st.hands[observer][physical_of[t]], false, 0, false))
        .collect();

    // Find representatives (identical tile/selection tsumogiri vs tedashi share transition)
    let mut reps = vec![0usize; legal_actions.len()];
    for (i, a) in legal_actions.iter().enumerate() {
        reps[i] = i;
        if matches!(a.atype, ActionType::Dahai | ActionType::RiichiDahai) {
            for j in 0..i {
                let b = &legal_actions[j];
                if b.atype == a.atype && b.tile == a.tile && b.selection.red() == a.selection.red()
                {
                    reps[i] = j;
                    break;
                }
            }
        }
    }
    // V4 abort-if-passed helpers & CandidateSegments precomputation
    let interruptions = usize::from(st.call_made) + (0..seats).map(|s| st.nuki[s]).sum::<usize>();
    let mut most_kans = 0usize;
    let mut total_kans_all = 0usize;
    let mut other_riichi = 0usize;
    for rel in 0..seats {
        let abs = to_abs(rel);
        let k = st.melds[abs].iter().filter(|m| m.mtype.is_kan()).count();
        total_kans_all += k;
        if k > most_kans {
            most_kans = k;
        }
        if rel > 0 && st.riichi[abs] > 0 {
            other_riichi += 1;
        }
    }
    let seat_riichi_flag: [u8; 4] = [
        u8::from(st.riichi[to_abs(0)] > 0),
        u8::from(st.riichi[to_abs(1)] > 0),
        u8::from(st.riichi[to_abs(2)] > 0),
        if seats > 3 { u8::from(st.riichi[to_abs(3)] > 0) } else { 0 },
    ];
    let mut v4_seg_codes = Vec::new();
    let mut discard_facts_written = 0u64;

    let mut first_tr_of = vec![0usize; legal_actions.len()];
    let mut tr_count = 0usize;

    for (ai, act) in legal_actions.iter().enumerate() {
        let rep = reps[ai];
        let is_rep = rep == ai;

        let (role_idx, comp, gate_kind) = action_role_info(act.atype, is_3p);
        let base_action = if is_response && (ai as i32) != pass_idx {
            pass_idx
        } else if act.atype == ActionType::RiichiDahai {
            legal_actions
                .iter()
                .position(|b| {
                    b.atype == ActionType::Dahai
                        && b.tile == act.tile
                        && b.selection == act.selection
                })
                .map(|j| j as i32)
                .unwrap_or(-1)
        } else {
            -1
        };

        if !is_v4 && !is_rep {
            action_meta.push(ActionMeta {
                first_transition: first_tr_of[rep],
                transition_count: 0,
                role_index: role_idx,
                composition: comp,
                gate_kind,
                base_action,
                representative: rep,
            });
            // Copy riichi exact if needed
            if act.atype == ActionType::RiichiDahai {
                let src_start = rep * action_exact_w;
                let dst_start = ai * action_exact_w;
                for k in 0..6 {
                    action_exact[dst_start + k] = action_exact[src_start + k];
                }
            }
            continue;
        }

        first_tr_of[ai] = tr_count;

        // Enumerate post-call discards for CHI/PON (or single transition for all other actions)
        let call_discards: Vec<Option<(usize, bool)>> = match act.atype {
            ActionType::Chi | ActionType::Pon => {
                let mut h_after = st.hands[observer];
                let mut r_after = st.hand_red[observer];
                if act.atype == ActionType::Pon {
                    h_after[act.tile] = h_after[act.tile].saturating_sub(2);
                    if act.selection.red() {
                        r_after &= !red_suit_bit(act.tile);
                    }
                } else {
                    for k in act.base..act.base + 3 {
                        if k == act.tile {
                            continue;
                        }
                        h_after[k] = h_after[k].saturating_sub(1);
                        if act.selection.red() && red_suit_bit(k) != 0 {
                            r_after &= !red_suit_bit(k);
                        }
                    }
                }
                let mut cds = Vec::new();
                for k in 0..34 {
                    if h_after[k] == 0 {
                        continue;
                    }
                    // Kuikae restriction
                    if act.atype == ActionType::Pon && k == act.tile {
                        continue;
                    }
                    if act.atype == ActionType::Chi {
                        if k == act.tile {
                            continue;
                        }
                        if act.tile == act.base && (act.base % 9) + 3 < 9 && k == act.base + 3 {
                            continue;
                        }
                        if act.tile == act.base + 2 && (act.base % 9) >= 1 && k == act.base - 1 {
                            continue;
                        }
                    }
                    let has_r = (r_after & red_suit_bit(k)) != 0;
                    let non_r = h_after[k] - if has_r { 1 } else { 0 };
                    if non_r > 0 {
                        cds.push(Some((k, false)));
                    }
                    if has_r {
                        cds.push(Some((k, true)));
                    }
                }
                if cds.is_empty() {
                    cds.push(None);
                }
                cds
            }
            _ => vec![None],
        };

        let n_sub = call_discards.len();
        for cd in call_discards {
            // Build after-hand state
            let mut h_after = st.hands[observer];
            let mut r_after = st.hand_red[observer];
            let mut m_after = st.melds[observer].clone();
            let mut nuki_after = st.nuki[observer];
            let mut discarded_kind: i32 = -1;
            let mut call_disc_kind: i32 = -1;
            let mut call_disc_red = false;

            match act.atype {
                ActionType::Dahai | ActionType::RiichiDahai => {
                    h_after[act.tile] = h_after[act.tile].saturating_sub(1);
                    if act.selection.red() {
                        r_after &= !red_suit_bit(act.tile);
                    }
                    discarded_kind = act.tile as i32;
                }
                ActionType::Chi | ActionType::Pon => {
                    let src_abs = st.last_event_abs_seat.max(0) as usize;
                    let dist = (src_abs + seats - observer) % seats;
                    let rel_src = if dist == 1 { 1 } else if dist == seats - 1 { 3 } else { 2 };
                    let aka = if st.last_event_aka {
                        AkaSource::CalledTile
                    } else if act.selection.red() {
                        AkaSource::ConsumedHandTile
                    } else {
                        AkaSource::None
                    };
                    if act.atype == ActionType::Pon {
                        h_after[act.tile] = h_after[act.tile].saturating_sub(2);
                        if act.selection.red() {
                            r_after &= !red_suit_bit(act.tile);
                        }
                        m_after.push(Meld {
                            mtype: MeldType::Pon,
                            base: act.tile,
                            called: act.tile,
                            rel_source: rel_src,
                            aka,
                        });
                    } else {
                        for k in act.base..act.base + 3 {
                            if k == act.tile {
                                continue;
                            }
                            h_after[k] = h_after[k].saturating_sub(1);
                            if act.selection.red() && red_suit_bit(k) != 0 {
                                r_after &= !red_suit_bit(k);
                            }
                        }
                        m_after.push(Meld {
                            mtype: MeldType::Chi,
                            base: act.base,
                            called: act.tile,
                            rel_source: 3,
                            aka,
                        });
                    }
                    if let Some((dk, dr)) = cd {
                        h_after[dk] = h_after[dk].saturating_sub(1);
                        if dr {
                            r_after &= !red_suit_bit(dk);
                        }
                        discarded_kind = dk as i32;
                        call_disc_kind = dk as i32;
                        call_disc_red = dr;
                    }
                }
                ActionType::Daiminkan => {
                    h_after[act.tile] = h_after[act.tile].saturating_sub(3);
                    r_after &= !red_suit_bit(act.tile);
                    m_after.push(Meld {
                        mtype: MeldType::Daiminkan,
                        base: act.tile,
                        called: act.tile,
                        rel_source: 1,
                        aka: if is_red_kind(act.tile, is_3p) {
                            AkaSource::ConsumedHandTile
                        } else {
                            AkaSource::None
                        },
                    });
                }
                ActionType::Ankan => {
                    h_after[act.tile] = 0;
                    r_after &= !red_suit_bit(act.tile);
                    m_after.push(Meld {
                        mtype: MeldType::Ankan,
                        base: act.tile,
                        called: act.tile,
                        rel_source: 0,
                        aka: if is_red_kind(act.tile, is_3p) {
                            AkaSource::ConsumedHandTile
                        } else {
                            AkaSource::None
                        },
                    });
                }
                ActionType::Kakan => {
                    h_after[act.tile] = h_after[act.tile].saturating_sub(1);
                    r_after &= !red_suit_bit(act.tile);
                    for m in &mut m_after {
                        if m.mtype == MeldType::Pon && m.base == act.tile {
                            m.mtype = MeldType::Kakan;
                            break;
                        }
                    }
                }
                ActionType::Nuki => {
                    h_after[PEI] = h_after[PEI].saturating_sub(1);
                    nuki_after += 1;
                }
                _ => {}
            }

            let menzen_after = m_after.iter().all(|m| !m.mtype.is_open());
            let mut dora_after = 0i32;
            for k in 0..34 {
                if h_after[k] > 0 {
                    dora_after += h_after[k] as i32 * st.dora_weight(k);
                }
            }
            dora_after += r_after.count_ones() as i32;
            for m in &m_after {
                for k in m.tiles() {
                    dora_after += st.dora_weight(k);
                }
                if m.has_red() {
                    dora_after += 1;
                }
            }
            if is_3p {
                dora_after += nuki_after as i32 * (1 + st.dora_weight(PEI));
            }

            let main_tile_phys = if act.atype == ActionType::Nuki {
                PEI as i32
            } else if matches!(
                act.atype,
                ActionType::TsumoAgari | ActionType::RonAgari | ActionType::Pass | ActionType::KyushuKyuhai
            ) {
                -1
            } else {
                act.tile as i32
            };

            let is_terminal = matches!(
                act.atype,
                ActionType::TsumoAgari | ActionType::RonAgari | ActionType::KyushuKyuhai
            );

            let mut sh_id = 0u8;
            let mut std_id = 0u8;
            let mut ch_id = 0u8;
            let mut ko_id = 0u8;
            let mut uke_kinds = 0u8;
            let mut wait_kinds = 0u8;
            let mut furiten_id = 0u8;
            let mut win_han_u8 = 0u8;
            let mut win_fu_u8 = 0u8;
            let mut win_yakuman_u8 = 0u8;
            let mut ura_ind_u8 = 0u8;

            let mut t_scalars = [0.0f32; 6];
            let mut d_exact = [0.0f32; 8];
            let mut uke_mask = 0u64;
            let mut wait_mask = 0u64;
            let mut wait_classes = [0u8; 34];

            if is_terminal {
                if matches!(act.atype, ActionType::TsumoAgari | ActionType::RonAgari) {
                    let is_tsumo = act.atype == ActionType::TsumoAgari;
                    let win_tile = if is_tsumo {
                        st.drawn_tile[observer].max(0) as usize
                    } else {
                        st.last_event_tile.max(0) as usize
                    };
                    let mut h13 = st.hands[observer];
                    if is_tsumo {
                        h13[win_tile] = h13[win_tile].saturating_sub(1);
                    }
                    let mut d_tot = st.count_hand_dora(observer);
                    if !is_tsumo {
                        d_tot += st.dora_weight(win_tile) + if st.last_event_aka { 1 } else { 0 };
                    }
                    let ws = score_win(
                        &h13,
                        &st.melds[observer],
                        win_tile,
                        ScoreParams {
                            seat_wind: st.seat_wind_tile(observer),
                            round_wind: st.round_wind_tile(),
                            riichi: st.riichi[observer],
                            ippatsu: st.ippatsu[observer],
                            rinshan: is_tsumo && st.last_event_rinshan,
                            haitei: st.live_wall == 0
                                && (is_tsumo || dkind == DecisionKind::Response),
                            chankan: !is_tsumo && dkind == DecisionKind::Chankan,
                            tsumo: is_tsumo,
                            dora_count: d_tot,
                        },
                    );
                    win_han_u8 = if ws.yakuman > 0 { 0 } else { ws.han.clamp(0, 13) as u8 };
                    win_fu_u8 = ws.fu_code().min(11) as u8;
                    win_yakuman_u8 = ws.yakuman.clamp(0, 12) as u8;
                    ura_ind_u8 = if st.riichi[observer] > 0 {
                        st.indicators.len().min(5) as u8
                    } else {
                        0
                    };

                    // Fill WinExact in action_exact
                    let mut deltas = [0i32; 4];
                    if is_tsumo {
                        settlement_tsumo(
                            is_3p,
                            ws.base,
                            observer,
                            st.dealer,
                            st.honba as i32,
                            &mut deltas[..seats],
                        );
                    } else {
                        let loser = st.last_event_abs_seat.max(0) as usize;
                        settlement_ron(
                            is_3p,
                            ws.base,
                            observer,
                            loser,
                            st.dealer,
                            st.honba as i32,
                            &mut deltas[..seats],
                        );
                    }
                    let mut after_sc = st.scores;
                    for s in 0..seats {
                        after_sc[s] += deltas[s];
                    }
                    after_sc[observer] += (st.kyotaku as i32) * 1000;
                    let ends = progression_finishes(
                        is_3p,
                        st.east_only,
                        st.kyoku_0,
                        &after_sc[..seats],
                        observer == st.dealer,
                    );
                    let rks = placement_ranks(&after_sc[..seats]);
                    let my_rank = rks[observer];
                    let pts_gain = (after_sc[observer] - st.scores[observer]) as f32;
                    let ax = &mut action_exact[ai * action_exact_w..(ai + 1) * action_exact_w];
                    ax[0] = if ends { 1.0 } else { 0.0 };
                    ax[1] = if ends {
                        rank_utility_for(is_3p, is_v4, my_rank)
                    } else {
                        0.0
                    };
                    ax[2] = if my_rank == 0 { 1.0 } else { 0.0 };
                    ax[3] = if my_rank == 1 { 1.0 } else { 0.0 };
                    ax[4] = if my_rank == 2 { 1.0 } else { 0.0 };
                    let off = if is_3p { 5 } else {
                        ax[5] = if my_rank == 3 { 1.0 } else { 0.0 };
                        6
                    };
                    ax[off] = pts_gain / 10_000.0;
                    ax[off + 1] = if observer == st.dealer && !ends { 1.0 } else { 0.0 };
                    ax[off + 2] = 0.0; // PAO
                    ax[off + 3] = if st.riichi[observer] > 0 { 1.0 } else { 0.0 };
                }
            } else {
                let poss = possible_draws_mask(&h_after, &m_after, nuki_after);
                let sh = analyze_shape(&h_after, m_after.len(), poss, is_3p);
                uke_mask = sh.ukeire;
                wait_mask = sh.waits;
                sh_id = (sh.shanten.min(6) + 1) as u8;
                std_id = (sh.standard.min(8) + 1) as u8;
                if m_after.is_empty() {
                    ch_id = (sh.chiitoi.min(6) + 1) as u8;
                    ko_id = (sh.kokushi.min(13) + 1) as u8;
                }
                uke_kinds = (uke_mask.count_ones() as usize).min(tiles) as u8;
                wait_kinds = (wait_mask.count_ones() as usize).min(13) as u8;

                // Furiten
                let mut river0 = st.river_mask[observer];
                if discarded_kind >= 0 {
                    river0 |= 1u64 << (discarded_kind as usize);
                }
                furiten_id = if (wait_mask & river0) != 0 {
                    1 // DISCARD
                } else if discarded_kind >= 0 {
                    if st.riichi[observer] > 0 && st.furiten_temp[observer] {
                        3 // RIICHI_PERSISTENT
                    } else {
                        0
                    }
                } else if st.furiten_temp[observer] || wait_offered {
                    if st.riichi[observer] > 0 { 3 } else { 2 }
                } else {
                    0
                };

                // Live ukeire & hit within 1..3
                let mut live_uke = 0usize;
                let mut m = uke_mask;
                while m != 0 {
                    let k = m.trailing_zeros() as usize;
                    m &= m - 1;
                    live_uke += unseen[k] as usize;
                }
                t_scalars[0] = round_bf16(live_uke as f32 / (tiles as f32));
                let mut hit_probs = [0.0f32; 3];
                for d in 1..=3 {
                    let hp = hit_within_prob(total_unseen, live_uke, d);
                    hit_probs[d - 1] = hp;
                    t_scalars[d] = round_bf16(hp);
                }

                // V4 TileField DISCARD_* facts (written once per discard kind from representative DAHAI)
                let write_tile_idx: Option<usize> = if is_v4 && is_rep && act.atype == ActionType::Dahai {
                    let bit = 1u64 << act.tile;
                    if act.selection.red() && (discard_facts_written & bit) != 0 {
                        None
                    } else {
                        discard_facts_written |= bit;
                        Some(canonical_tile_of[act.tile] as usize)
                    }
                } else {
                    None
                };
                if let Some(t_tok) = write_tile_idx {
                    let row_off = t_tok * layout.tile.width;
                    let mut live_waits_cnt = 0usize;
                    let mut wm = wait_mask;
                    while wm != 0 {
                        let k = wm.trailing_zeros() as usize;
                        wm &= wm - 1;
                        live_waits_cnt += unseen[k] as usize;
                    }
                    tile_cat[row_off + 28] = sh_id;
                    tile_cat[row_off + 29] = uke_kinds;
                    tile_cat[row_off + 30] = wait_kinds;
                    tile_cat[row_off + 31] = furiten_id;
                    tile_cat[row_off + 32] = dora_after.clamp(0, 23) as u8;
                    tile_cat[row_off + 33] = u8::from(wait_mask != 0);
                    for d in 0..3 {
                        tile_cat[row_off + 35 + d] =
                            (hit_probs[d] * 128.0).round().clamp(0.0, 128.0) as u8;
                    }
                    tile_cat[row_off + 38] = live_waits_cnt.min(52) as u8;
                } else if is_v4 && act.atype == ActionType::RiichiDahai {
                    let t_tok = canonical_tile_of[act.tile] as usize;
                    tile_cat[t_tok * layout.tile.width + 34] = 1; // DISCARD_RIICHI
                }

                // Wait scoring & WaitProjection
                if wait_mask != 0 {
                    let declares = act.atype == ActionType::RiichiDahai;
                    let eff_riichi = if declares {
                        if !st.interrupted && st.before_first_discard[observer] {
                            2
                        } else {
                            1
                        }
                    } else {
                        st.riichi[observer]
                    };
                    let ron_blocked = furiten_id == 1 || furiten_id == 3;
                    let (live_ron_dama, live_tsumo_dama, proj_main, proj_dama) = project_waits(
                        st,
                        observer,
                        &h_after,
                        &m_after,
                        dora_after,
                        wait_mask,
                        &unseen,
                        unseen_red_mask,
                        eff_riichi,
                        declares,
                        ron_blocked,
                        is_v4,
                        &mut wait_classes,
                    );
                    t_scalars[4] = round_bf16(live_ron_dama as f32 / 16.0);
                    t_scalars[5] = round_bf16(live_tsumo_dama as f32 / 16.0);
                    if let Some(t_tok) = write_tile_idx {
                        let row_off = t_tok * layout.tile.width;
                        tile_cat[row_off + 39] = live_ron_dama.min(52) as u8;
                        tile_cat[row_off + 40] = live_tsumo_dama.min(52) as u8;
                    }
                    d_exact = [
                        proj_main[0],
                        proj_main[1] / 16.0,
                        proj_main[2],
                        proj_main[3],
                        proj_main[4] / 10_000.0,
                        proj_main[5],
                        proj_main[6],
                        proj_main[7] / 10_000.0,
                    ];
                    if declares {
                        let ax = &mut action_exact[ai * action_exact_w..(ai + 1) * action_exact_w];
                        ax[0] = proj_main[2] - proj_dama[2];
                        ax[1] = proj_main[3] - proj_dama[3];
                        ax[2] = (proj_main[4] - proj_dama[4]) / 10_000.0;
                        ax[3] = proj_main[5] - proj_dama[5];
                        ax[4] = proj_main[6] - proj_dama[6];
                        ax[5] = (proj_main[7] - proj_dama[7]) / 10_000.0;
                    }
                }
            }

            // Write transition category row
            trans_cat.push(action_type_vocab_id(act.atype, is_3p));
            trans_cat.push(tok_of(main_tile_phys));
            trans_cat.push((act.selection as u8) + 1);
            trans_cat.push(tok_of(call_disc_kind));
            trans_cat.push(u8::from(call_disc_red));
            trans_cat.push(u8::from(menzen_after));
            trans_cat.push(sh_id);
            trans_cat.push(std_id);
            trans_cat.push(ch_id);
            trans_cat.push(ko_id);
            trans_cat.push(uke_kinds);
            trans_cat.push(wait_kinds);
            trans_cat.push(furiten_id);
            trans_cat.push(dora_after.clamp(0, if is_3p { 26 } else { 23 }) as u8);
            trans_cat.push(win_han_u8);
            trans_cat.push(win_fu_u8);
            trans_cat.push(win_yakuman_u8);
            trans_cat.push(ura_ind_u8);
            if is_v4 {
                let abort_id: u8 = if discarded_kind >= 0 {
                    let broken = interruptions + usize::from(call_disc_kind >= 0);
                    let total_disc = if broken == 0 {
                        st.pub_events.len() + 1
                    } else {
                        0
                    };
                    if broken == 0 && total_disc == seats && discarded_kind >= TON as i32 && discarded_kind <= PEI as i32 {
                        let w = discarded_kind as usize;
                        if st.pub_events.iter().all(|e| e.tile == w) {
                            1 // FOUR_WINDS
                        } else {
                            0
                        }
                    } else if act.atype == ActionType::RiichiDahai && other_riichi == seats - 1 {
                        2 // FOUR_RIICHI
                    } else if total_kans_all == 4 && most_kans != 4 {
                        3 // FOUR_KANS
                    } else {
                        0
                    }
                } else {
                    0
                };
                trans_cat.push(abort_id);
            }

            trans_scalar.extend_from_slice(&t_scalars);
            discard_exact.extend_from_slice(&d_exact);

            // Transition key codes: [1 (round) + seats + tiles]
            let source_rel = match act.atype {
                ActionType::Chi | ActionType::Pon | ActionType::Daiminkan | ActionType::RonAgari
                    if st.last_event_abs_seat >= 0 =>
                {
                    to_rel(st.last_event_abs_seat as usize) as i32
                }
                _ => -1,
            };
            trans_code.push(0); // round code = 0
            for s in 0..seats {
                trans_code.push((1 + s * 2 + if source_rel == s as i32 { 1 } else { 0 }) as u8);
            }
            let tile_start_idx = trans_code.len();
            trans_code.extend_from_slice(&hand_codes);
            for t in 0..tiles {
                let phys = physical_of[t];
                let bit = 1u64 << phys;
                let changed = h_after[phys] != st.hands[observer][phys]
                    || (uke_mask & bit) != 0
                    || (wait_mask & bit) != 0
                    || phys as i32 == discarded_kind;
                if changed {
                    trans_code[tile_start_idx + t] = encode_tile_code(
                        h_after[phys],
                        (uke_mask & bit) != 0,
                        wait_classes[phys],
                        phys as i32 == discarded_kind,
                    );
                }
            }
            if is_v4 {
                // 6 CandidateSegments slots x 34 tiles:
                // 0: ukeireRiver (ukeire*2 + own_river)
                for t in 0..tiles {
                    let phys = physical_of[t];
                    let uke = u8::from((uke_mask & (1u64 << phys)) != 0);
                    v4_seg_codes.push(uke * 2 + tile_own_river[t]);
                }
                // 1: ukeireDora (ukeire*5 + dora)
                for t in 0..tiles {
                    let phys = physical_of[t];
                    let uke = u8::from((uke_mask & (1u64 << phys)) != 0);
                    v4_seg_codes.push(uke * 5 + tile_dora_vals[t]);
                }
                // 2..5: waitDiscardSafetyRiichi[seat] (wait*16 + discarded*8 + safety*2 + riichi)
                for seat in 0..seats {
                    let r_flag = seat_riichi_flag[seat];
                    for t in 0..tiles {
                        let phys = physical_of[t];
                        let w_flag = u8::from(wait_classes[phys] != 0);
                        let d_flag = u8::from(phys as i32 == discarded_kind);
                        let saf = safety_grade(seat, phys);
                        v4_seg_codes.push(w_flag * 16 + d_flag * 8 + saf * 2 + r_flag);
                    }
                }
            }
            tr_count += 1;
        }

        action_meta.push(ActionMeta {
            first_transition: first_tr_of[ai],
            transition_count: n_sub,
            role_index: role_idx,
            composition: comp,
            gate_kind,
            base_action,
            representative: ai,
        });
    }

    SingleRowInputs {
        is_3p,
        seats,
        tiles,
        events: num_pub,
        actions: legal_actions.len(),
        transitions: tr_count,
        round_cat,
        round_scalar,
        seat_cat,
        seat_scalar,
        tile_cat,
        event_cat,
        event_scalar,
        relation,
        trans_cat,
        trans_scalar,
        trans_code,
        discard_exact,
        action_exact,
        action_meta,
        canonical_tile_of,
        v4_board_facts,
        v4_seg_codes,
    }
}

fn yakuhai_han(tile: usize, seat_wind: usize, round_wind: usize) -> usize {
    if tile >= 31 {
        1
    } else {
        usize::from(tile == seat_wind) + usize::from(tile == round_wind)
    }
}

fn action_type_vocab_id(atype: ActionType, is_3p: bool) -> u8 {
    if !is_3p {
        match atype {
            ActionType::Dahai => 1,
            ActionType::Chi => 2,
            ActionType::Pon => 3,
            ActionType::Daiminkan => 4,
            ActionType::Ankan => 5,
            ActionType::Kakan => 6,
            ActionType::RiichiDahai => 7,
            ActionType::TsumoAgari => 8,
            ActionType::RonAgari => 9,
            ActionType::Pass => 10,
            ActionType::KyushuKyuhai => 11,
            ActionType::Nuki => 0,
        }
    } else {
        match atype {
            ActionType::Dahai => 1,
            ActionType::Pon => 2,
            ActionType::Daiminkan => 3,
            ActionType::Ankan => 4,
            ActionType::Kakan => 5,
            ActionType::RiichiDahai => 6,
            ActionType::TsumoAgari => 7,
            ActionType::RonAgari => 8,
            ActionType::Pass => 9,
            ActionType::KyushuKyuhai => 10,
            ActionType::Nuki => 11,
            ActionType::Chi => 0,
        }
    }
}

/// Returns `(role_index, composition, gate_kind)`.
fn action_role_info(atype: ActionType, is_3p: bool) -> (usize, u8, u8) {
    // 4P roles: DISCARD(0), RIICHI(1,g0), CALL(2,g1), KAN(3,g2), TSUMO(4,g3), RON(5,g4), KYUSHU(6,g5), PASS(7)
    // 3P roles: DISCARD(0), RIICHI(1,g0), CALL(2,g1), KAN(3,g2), TSUMO(4,g3), RON(5,g4), KYUSHU(6,g5), NUKI(7,g6), PASS(8)
    match atype {
        ActionType::Dahai => (0, 0, 255),
        ActionType::RiichiDahai => (1, 1, 0),
        ActionType::Chi | ActionType::Pon | ActionType::Daiminkan => (2, 2, 1),
        ActionType::Ankan | ActionType::Kakan => (3, 3, 2),
        ActionType::TsumoAgari => (4, 3, 3),
        ActionType::RonAgari => (5, 2, 4),
        ActionType::KyushuKyuhai => (6, 3, 5),
        ActionType::Nuki => (7, 3, 6),
        ActionType::Pass => (if is_3p { 8 } else { 7 }, 4, 255),
    }
}

fn possible_draws_mask(hand: &[u8; 34], melds: &[Meld], nuki: usize) -> u64 {
    let mut poss = ALL_KINDS_4P;
    for k in 0..34 {
        let mut owned = hand[k] as usize + if k == PEI { nuki } else { 0 };
        for m in melds {
            if (m.kinds_mask() & (1u64 << k)) != 0 {
                owned += if m.mtype == MeldType::Chi { 1 } else { m.mtype.size() };
            }
        }
        if owned >= 4 {
            poss &= !(1u64 << k);
        }
    }
    poss
}

fn hit_within_prob(total: usize, targets: usize, draws: usize) -> f32 {
    if total == 0 || targets == 0 {
        return 0.0;
    }
    let mut miss = 1.0f64;
    for d in 0..draws {
        if total <= targets + d {
            miss = 0.0;
            break;
        }
        miss *= (total - targets - d) as f64 / (total - d) as f64;
    }
    (1.0 - miss) as f32
}

fn pass_grade_id(
    st: &RoundState,
    winner: usize,
    loser: usize,
    _self_wins: bool,
    is_ron: bool,
    opp_pays: bool,
) -> u8 {
    let above = |sa: i32, ia: usize, sb: i32, ib: usize| sa > sb || (sa == sb && ia < ib);
    if above(st.scores[winner], winner, st.scores[loser], loser) {
        return 1; // NOT_NEEDED
    }
    const BASES: [i32; 12] = [240, 320, 480, 640, 960, 1280, 1920, 2000, 3000, 4000, 6000, 8000];
    let mut deltas = [0i32; 4];
    for (gi, &base) in BASES.iter().enumerate() {
        let (gain, loss) = if is_ron {
            let dummy_loser = if winner == 0 { 1 } else { 0 };
            settlement_ron(
                st.is_3p,
                base,
                winner,
                dummy_loser,
                st.dealer,
                st.honba as i32,
                &mut deltas[..st.seats],
            );
            let g = deltas[winner] + (st.kyotaku as i32) * 1000;
            let l = if opp_pays { -deltas[dummy_loser] } else { 0 };
            (g, l)
        } else {
            settlement_tsumo(
                st.is_3p,
                base,
                winner,
                st.dealer,
                st.honba as i32,
                &mut deltas[..st.seats],
            );
            let g = deltas[winner] + (st.kyotaku as i32) * 1000;
            let l = -deltas[loser];
            (g, l)
        };
        if above(st.scores[winner] + gain, winner, st.scores[loser] - loss, loser) {
            return (gi + 2) as u8;
        }
    }
    14 // UNREACHABLE
}

fn rank_utility_for(is_3p: bool, is_v4: bool, rank: usize) -> f32 {
    if is_v4 && !is_3p {
        const AVG_4P: [f32; 4] = [1.0, 1.0 / 3.0, -1.0 / 3.0, -1.0];
        AVG_4P[rank.min(3)]
    } else {
        rank_utility(is_3p, rank)
    }
}

#[allow(clippy::too_many_arguments)]
fn project_waits(
    st: &RoundState,
    observer: usize,
    h_after: &[u8; 34],
    m_after: &[Meld],
    dora_after: i32,
    wait_mask: u64,
    unseen: &[u8; 34],
    unseen_red_mask: u64,
    eff_riichi: u8,
    declares: bool,
    ron_blocked: bool,
    is_v4: bool,
    wait_classes: &mut [u8; 34],
) -> (usize, usize, [f32; 8], [f32; 8]) {
    let mut live_ron_dama = 0usize;
    let mut live_tsumo_dama = 0usize;
    let mut live_waits = 0usize;

    let mut run_proj = |riichi_st: u8, dec_r: bool, record_classes: bool| -> [f32; 8] {
        let mut out = [0.0f32; 8];
        out[0] = 1.0;
        let mut lw = 0usize;
        let mut ron_w = 0i64;
        let mut ron_pts = 0i64;
        let mut ron_ends = [0i64; 4];
        let mut tsumo_w = 0i64;
        let mut tsumo_pts = 0i64;
        let mut tsumo_ends = [0i64; 4];
        let mut deltas = [0i32; 4];
        let mut after_sc = [0i32; 4];

        let mut wm = wait_mask;
        while wm != 0 {
            let wt = wm.trailing_zeros() as usize;
            wm &= wm - 1;
            let u = unseen[wt] as usize;
            lw += u;
            let red_c = usize::from((unseen_red_mask & (1u64 << wt)) != 0);
            let plain_c = u.saturating_sub(red_c);

            for &(is_red_w, copies) in &[(false, plain_c), (true, red_c)] {
                let d_tot = dora_after + st.dora_weight(wt) + i32::from(is_red_w);
                let ws_ron = score_win(
                    h_after,
                    m_after,
                    wt,
                    ScoreParams {
                        seat_wind: st.seat_wind_tile(observer),
                        round_wind: st.round_wind_tile(),
                        riichi: riichi_st,
                        ippatsu: false,
                        rinshan: false,
                        haitei: false,
                        chankan: false,
                        tsumo: false,
                        dora_count: d_tot,
                    },
                );
                let ws_tsumo = score_win(
                    h_after,
                    m_after,
                    wt,
                    ScoreParams {
                        seat_wind: st.seat_wind_tile(observer),
                        round_wind: st.round_wind_tile(),
                        riichi: riichi_st,
                        ippatsu: false,
                        rinshan: false,
                        haitei: false,
                        chankan: false,
                        tsumo: true,
                        dora_count: d_tot,
                    },
                );
                if !is_red_w && record_classes {
                    wait_classes[wt] = if ws_ron.base > 0 {
                        if ws_ron.yakuman > 0 || ws_ron.han >= 6 {
                            4 // HAN_6_PLUS
                        } else if ws_ron.han >= 3 {
                            3 // HAN_3_5
                        } else {
                            2 // HAN_1_2
                        }
                    } else if ws_tsumo.base > 0 {
                        1 // TSUMO_ONLY
                    } else {
                        0
                    };
                }
                if !is_red_w && riichi_st == 0 {
                    if ws_ron.base > 0 {
                        live_ron_dama += u;
                    }
                    if ws_tsumo.base > 0 {
                        live_tsumo_dama += u;
                    }
                }

                if copies == 0 {
                    continue;
                }
                let cp = copies as i64;
                if !ron_blocked && ws_ron.base > 0 {
                    for from_rel in 1..st.seats {
                        let loser = (observer + from_rel) % st.seats;
                        settlement_ron(
                            st.is_3p,
                            ws_ron.base,
                            observer,
                            loser,
                            st.dealer,
                            st.honba as i32,
                            &mut deltas[..st.seats],
                        );
                        for s in 0..st.seats {
                            after_sc[s] = st.scores[s] + deltas[s];
                        }
                        after_sc[observer] += (st.kyotaku as i32) * 1000;
                        let fin = progression_finishes(
                            st.is_3p,
                            st.east_only,
                            st.kyoku_0,
                            &after_sc[..st.seats],
                            observer == st.dealer,
                        );
                        ron_w += cp;
                        ron_pts += cp * (after_sc[observer] - st.scores[observer]) as i64;
                        if fin {
                            let rks = placement_ranks(&after_sc[..st.seats]);
                            ron_ends[rks[observer]] += cp;
                        }
                    }
                }
                if ws_tsumo.base > 0 {
                    settlement_tsumo(
                        st.is_3p,
                        ws_tsumo.base,
                        observer,
                        st.dealer,
                        st.honba as i32,
                        &mut deltas[..st.seats],
                    );
                    for s in 0..st.seats {
                        after_sc[s] = st.scores[s] + deltas[s];
                    }
                    after_sc[observer] += (st.kyotaku as i32) * 1000;
                    let fin = progression_finishes(
                        st.is_3p,
                        st.east_only,
                        st.kyoku_0,
                        &after_sc[..st.seats],
                        observer == st.dealer,
                    );
                    tsumo_w += cp;
                    tsumo_pts += cp * (after_sc[observer] - st.scores[observer]) as i64;
                    if fin {
                        let rks = placement_ranks(&after_sc[..st.seats]);
                        tsumo_ends[rks[observer]] += cp;
                    }
                }
            }
            let _ = dec_r;
        }
        out[1] = lw as f32;
        if ron_w > 0 {
            let mut ends_tot = 0i64;
            let mut util = 0.0f64;
            for r in 0..st.seats {
                ends_tot += ron_ends[r];
                util += (ron_ends[r] as f64) * (rank_utility_for(st.is_3p, is_v4, r) as f64);
            }
            out[2] = (ends_tot as f64 / ron_w as f64) as f32;
            out[3] = (util / ron_w as f64) as f32;
            out[4] = (ron_pts as f64 / ron_w as f64) as f32;
        }
        if tsumo_w > 0 {
            let mut ends_tot = 0i64;
            let mut util = 0.0f64;
            for r in 0..st.seats {
                ends_tot += tsumo_ends[r];
                util += (tsumo_ends[r] as f64) * (rank_utility_for(st.is_3p, is_v4, r) as f64);
            }
            out[5] = (ends_tot as f64 / tsumo_w as f64) as f32;
            out[6] = (util / tsumo_w as f64) as f32;
            out[7] = (tsumo_pts as f64 / tsumo_w as f64) as f32;
        }
        out
    };

    let proj_main = run_proj(eff_riichi, declares, true);
    let proj_dama = if declares {
        run_proj(0, false, false)
    } else if eff_riichi > 0 {
        let _ = run_proj(0, false, false);
        [0.0; 8]
    } else {
        proj_main
    };
    let _ = &mut live_waits;
    (live_ron_dama, live_tsumo_dama, proj_main, proj_dama)
}
