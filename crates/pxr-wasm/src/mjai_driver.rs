//! 4P MJAI round replay, legal-action generation, and PxR feature-batch builder.

use serde::Deserialize;

use crate::nn::{DecisionInput, N_ACTIONS, PolicyEvalOut, PxrWeights, ReaderState};
use crate::pxr::play::actions::{self, counts_of, red_of, slot_of};
use crate::pxr::play::batch::{self as b, Layout, Out, Sizes};
use crate::pxr::play::inputs::{Board, View};
use crate::pxr::play::kyoku::{Kyoku, LIVE_WALL};
use crate::pxr::rules::shanten::HandShanten;
use crate::pxr::rules::tiles::{FIVES, YAOCHU};
use crate::rv::action::{Action, ActionType};
use crate::rv::hand_evaluator::HandEvaluator;
use crate::rv::types::{Conditions, Meld, MeldType, Wind};

#[derive(Debug, Clone, Deserialize)]
pub struct MjaiEvent {
    #[serde(rename = "type")]
    pub etype: String,
    #[serde(default)]
    pub actor: Option<usize>,
    #[serde(default)]
    pub target: Option<usize>,
    #[serde(default)]
    pub pai: Option<String>,
    #[serde(default)]
    pub consumed: Option<Vec<String>>,
    #[serde(default)]
    pub tsumogiri: Option<bool>,
    #[serde(default)]
    pub dora_marker: Option<String>,
    #[serde(default)]
    pub bakaze: Option<String>,
    #[serde(default)]
    pub kyoku: Option<usize>,
    #[serde(default)]
    pub honba: Option<u8>,
    #[serde(default)]
    pub kyotaku: Option<u32>,
    #[serde(default)]
    pub oya: Option<u8>,
    #[serde(default)]
    pub scores: Option<Vec<i32>>,
    #[serde(default)]
    pub tehais: Option<Vec<Vec<String>>>,
    #[serde(default)]
    pub reason: Option<String>,
}

pub fn parse_tile(s: &str) -> Option<(u8, bool)> {
    match s {
        "0m" => return Some((4, true)),
        "0p" => return Some((13, true)),
        "0s" => return Some((22, true)),
        "E" => return Some((27, false)),
        "S" => return Some((28, false)),
        "W" => return Some((29, false)),
        "N" => return Some((30, false)),
        "P" => return Some((31, false)),
        "F" => return Some((32, false)),
        "C" => return Some((33, false)),
        _ => {}
    }
    let bytes = s.as_bytes();
    let (n, suit, red) = match bytes {
        [n, x] => (*n, *x, false),
        [n, x, b'r'] => (*n, *x, true),
        _ => return None,
    };
    let suit_idx = match suit {
        b'm' => 0u8,
        b'p' => 1u8,
        b's' => 2u8,
        _ => return None,
    };
    if !(b'1'..=b'9').contains(&n) || (red && n != b'5') {
        return None;
    }
    Some((9 * suit_idx + (n - b'1'), red))
}

pub fn tile_str(kind: usize, red: bool) -> String {
    if kind >= 27 {
        return match kind {
            27 => "E",
            28 => "S",
            29 => "W",
            30 => "N",
            31 => "P",
            32 => "F",
            33 => "C",
            _ => "?",
        }
        .to_string();
    }
    let suit = match kind / 9 {
        0 => 'm',
        1 => 'p',
        _ => 's',
    };
    let num = (kind % 9) + 1;
    if red && num == 5 {
        format!("5{suit}r")
    } else {
        format!("{num}{suit}")
    }
}

pub fn slot_str(slot: usize) -> String {
    match slot {
        34 => "5mr".to_string(),
        35 => "5pr".to_string(),
        36 => "5sr".to_string(),
        k => tile_str(k, false),
    }
}

pub fn id_of_tile(k: u8, red: bool) -> u8 {
    4 * k + u8::from(!red)
}

fn fresh_id(ids: &[u8], s: &str) -> Result<u8, String> {
    let (k, red) = parse_tile(s).ok_or_else(|| format!("Invalid tile: {s}"))?;
    if red {
        return Ok(4 * k);
    }
    let five = FIVES.contains(&usize::from(k));
    (4 * k + u8::from(five)..4 * k + 4)
        .find(|t| !ids.contains(t))
        .or_else(|| (five && !ids.contains(&(4 * k))).then_some(4 * k + 3))
        .or_else(|| Some(4 * k + 1))
        .ok_or_else(|| format!("Could not allocate id for {s}"))
}

fn take_tile(ids: &mut Vec<u8>, s: &str) -> Result<u8, String> {
    let (k, red) = parse_tile(s).ok_or_else(|| format!("Invalid tile: {s}"))?;
    if let Some(i) = ids
        .iter()
        .position(|&t| t / 4 == k && (red_of(t).is_some() == red))
    {
        return Ok(ids.swap_remove(i));
    }
    if let Some(i) = ids.iter().position(|&t| t / 4 == k) {
        return Ok(ids.swap_remove(i));
    }
    Err(format!("Tile {s} not in hand"))
}

pub struct PxrTable {
    pub hands: [Vec<u8>; 4],
    pub melds: [Vec<Meld>; 4],
    pub discards: [Vec<u8>; 4],
    pub drawn: Option<u8>,
    pub scores: [i32; 4],
    pub oya: u8,
    pub round_wind: u8,
    pub east_only: bool,
    pub honba: u8,
    pub sticks: u32,
    pub doras: Vec<u8>,
    pub live: u8,
    pub kyoku: Kyoku,
    pub reader: ReaderState,
    pub riichi: [bool; 4],
    pub double_riichi: [bool; 4],
    pub ippatsu: [bool; 4],
    pub first_turn_ok: [bool; 4],
    pub rinshan: bool,
    pub total_kans: usize,
    pub furiten_temp: [bool; 4],
    pub furiten_riichi: [bool; 4],
    pub kuikae_mask: [u64; 4],
    pub last_discard_actor: Option<usize>,
    pub last_discard_tile: Option<u8>,
}

impl Board for PxrTable {
    fn hand(&self, seat: usize) -> &[u8] {
        &self.hands[seat]
    }
    fn melds(&self, seat: usize) -> &[Meld] {
        &self.melds[seat]
    }
    fn discards(&self, seat: usize) -> &[u8] {
        &self.discards[seat]
    }
    fn drawn(&self) -> Option<u8> {
        self.drawn
    }
    fn score(&self, seat: usize) -> i32 {
        self.scores[seat]
    }
    fn oya(&self) -> u8 {
        self.oya
    }
    fn round_wind(&self) -> u8 {
        self.round_wind
    }
    fn progress_round_wind(&self) -> u8 {
        if self.east_only {
            self.round_wind.saturating_add(1).min(3)
        } else {
            self.round_wind
        }
    }
    fn honba(&self) -> u8 {
        self.honba
    }
    fn sticks(&self) -> u32 {
        self.sticks
    }
    fn doras(&self) -> &[u8] {
        &self.doras
    }
    fn live(&self) -> u8 {
        self.live
    }
}

impl PxrTable {
    pub fn from_start_kyoku(weights: &PxrWeights, ev: &MjaiEvent, east_only: bool) -> Result<Self, String> {
        let round_wind: u8 = match ev.bakaze.as_deref().unwrap_or("E") {
            "E" => 0,
            "S" => 1,
            "W" => 2,
            "N" => 3,
            _ => 0,
        };
        let oya = ev.oya.unwrap_or(0) % 4;
        let honba = ev.honba.unwrap_or(0);
        let sticks = ev.kyotaku.unwrap_or(0);
        let mut scores = [25000i32; 4];
        if let Some(sc) = &ev.scores {
            for i in 0..4.min(sc.len()) {
                scores[i] = sc[i];
            }
        }
        let (dm_k, dm_r) = ev
            .dora_marker
            .as_deref()
            .and_then(parse_tile)
            .unwrap_or((0, false));
        let marker = id_of_tile(dm_k, dm_r);

        let mut hands: [Vec<u8>; 4] = Default::default();
        if let Some(tehais) = &ev.tehais {
            for s in 0..4.min(tehais.len()) {
                for t in &tehais[s] {
                    if matches!(t.as_str(), "?" | "back") {
                        continue;
                    }
                    let id = fresh_id(&hands[s], t)?;
                    hands[s].push(id);
                }
            }
        }
        let progress_round = if east_only {
            round_wind.saturating_add(1).min(3)
        } else {
            round_wind
        };
        let kyoku = Kyoku::start(progress_round, oya, honba, sticks, scores, marker);
        let reader = ReaderState::start(weights, &kyoku.ctx);
        Ok(Self {
            hands,
            melds: Default::default(),
            discards: Default::default(),
            drawn: None,
            scores,
            oya,
            round_wind,
            east_only,
            honba,
            sticks,
            doras: vec![marker],
            live: LIVE_WALL as u8,
            kyoku,
            reader,
            riichi: [false; 4],
            double_riichi: [false; 4],
            ippatsu: [false; 4],
            first_turn_ok: [true; 4],
            rinshan: false,
            total_kans: 0,
            furiten_temp: [false; 4],
            furiten_riichi: [false; 4],
            kuikae_mask: [0; 4],
            last_discard_actor: None,
            last_discard_tile: None,
        })
    }

    pub fn sync_reader(&mut self, weights: &PxrWeights) {
        let end = self.kyoku.ev.len();
        for t in self.kyoku.stepped..end {
            let ci_before = self.kyoku.sched.ci;
            let kc_before = self.kyoku.sched.kc;
            let take_step_before = self.kyoku.sched.take_step;
            let row = self.kyoku.ev[t];
            let step = self.kyoku.sched.step(&row, t);
            self.reader.step_event(
                weights,
                &self.kyoku.ctx,
                &step,
                t as i16,
                &ci_before,
                &kc_before,
                &take_step_before,
            );
        }
        self.kyoku.stepped = end;
    }

    pub fn apply_event(&mut self, ev: &MjaiEvent) -> Result<(), String> {
        match ev.etype.as_str() {
            "tsumo" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    self.live = self.live.saturating_sub(1);
                    self.kyoku.drew();
                    self.kuikae_mask[a] = 0;
                    self.furiten_temp[a] = false;
                    if let Some(pai) = ev.pai.as_deref() {
                        if !matches!(pai, "?" | "back") {
                            let id = fresh_id(&self.hands[a], pai)?;
                            self.hands[a].push(id);
                            self.drawn = Some(id);
                        }
                    }
                }
            }
            "dahai" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    if let Some(pai) = ev.pai.as_deref() {
                        let id = take_tile(&mut self.hands[a], pai).unwrap_or_else(|_| {
                            let (k, r) = parse_tile(pai).unwrap_or((0, false));
                            id_of_tile(k, r)
                        });
                        self.discards[a].push(id);
                        self.kyoku.dahai(a, id, ev.tsumogiri.unwrap_or(false));
                        self.drawn = None;
                        self.rinshan = false;
                        self.kuikae_mask[a] = 0;
                        self.first_turn_ok[a] = false;
                        if !self.riichi[a] {
                            self.ippatsu[a] = false;
                        } else if self.kyoku.sched.decl[a] == 0 {
                            self.ippatsu[a] = false;
                        }
                        self.last_discard_actor = Some(a);
                        self.last_discard_tile = Some(id);
                        // Update temporary / riichi furiten for non-discarders if this tile completes their hand
                        let k = usize::from(id / 4);
                        for s in 0..4 {
                            if s == a {
                                continue;
                            }
                            if self.is_waiting_on(s, k) {
                                self.furiten_temp[s] = true;
                                if self.riichi[s] {
                                    self.furiten_riichi[s] = true;
                                }
                            }
                        }
                    }
                }
            }
            "reach" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    self.kyoku.declare(a);
                    self.riichi[a] = true;
                    if self.first_turn_ok[a] {
                        self.double_riichi[a] = true;
                    }
                    self.ippatsu[a] = true;
                }
            }
            "reach_accepted" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    self.scores[a] -= 1000;
                    self.sticks += 1;
                }
            }
            "chi" | "pon" | "daiminkan" => {
                let a = ev.actor.unwrap_or(0);
                let from = ev.target.unwrap_or(0) as i8;
                if a < 4 {
                    self.first_turn_ok = [false; 4];
                    self.ippatsu = [false; 4];
                    self.drawn = None;
                    let mut tiles = Vec::with_capacity(4);
                    if let Some(cons) = &ev.consumed {
                        for c in cons {
                            let id = take_tile(&mut self.hands[a], c).unwrap_or_else(|_| {
                                let (k, r) = parse_tile(c).unwrap_or((0, false));
                                id_of_tile(k, r)
                            });
                            tiles.push(id);
                        }
                    }
                    let pai = ev.pai.as_deref().unwrap_or("1m");
                    let called = fresh_id(&tiles, pai)?;
                    let called_k = usize::from(called / 4);
                    tiles.push(called);
                    tiles.sort_unstable();
                    let meld_type = match ev.etype.as_str() {
                        "chi" => MeldType::Chi,
                        "pon" => MeldType::Pon,
                        _ => MeldType::Daiminkan,
                    };
                    if meld_type == MeldType::Daiminkan {
                        self.total_kans += 1;
                        self.rinshan = true;
                    } else if meld_type == MeldType::Pon {
                        self.kuikae_mask[a] = 1u64 << called_k;
                    } else if meld_type == MeldType::Chi {
                        let mut mask = 1u64 << called_k;
                        let mut ks: Vec<usize> = tiles.iter().map(|&t| usize::from(t / 4)).collect();
                        ks.sort_unstable();
                        let min_k = ks[0];
                        let max_k = ks[2];
                        let suit_base = (called_k / 9) * 9;
                        if called_k == min_k && max_k % 9 < 8 {
                            mask |= 1u64 << (max_k + 1);
                        } else if called_k == max_k && min_k > suit_base {
                            mask |= 1u64 << (min_k - 1);
                        }
                        self.kuikae_mask[a] = mask;
                    }
                    let m = Meld::new(meld_type, tiles, true, from, Some(called));
                    self.kyoku.meld(a, &m);
                    self.melds[a].push(m);
                }
            }
            "ankan" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    self.first_turn_ok = [false; 4];
                    self.ippatsu = [false; 4];
                    self.drawn = None;
                    self.rinshan = true;
                    self.total_kans += 1;
                    let mut tiles = Vec::with_capacity(4);
                    if let Some(cons) = &ev.consumed {
                        for c in cons {
                            let id = take_tile(&mut self.hands[a], c).unwrap_or_else(|_| {
                                let (k, r) = parse_tile(c).unwrap_or((0, false));
                                id_of_tile(k, r)
                            });
                            tiles.push(id);
                        }
                    }
                    let m = Meld::new(MeldType::Ankan, tiles, false, -1, None);
                    self.kyoku.meld(a, &m);
                    self.melds[a].push(m);
                }
            }
            "kakan" => {
                let a = ev.actor.unwrap_or(0);
                if a < 4 {
                    self.first_turn_ok = [false; 4];
                    self.ippatsu = [false; 4];
                    self.drawn = None;
                    self.rinshan = true;
                    self.total_kans += 1;
                    let pai = ev.pai.as_deref().unwrap_or("1m");
                    let added = take_tile(&mut self.hands[a], pai).unwrap_or_else(|_| {
                        let (k, r) = parse_tile(pai).unwrap_or((0, false));
                        id_of_tile(k, r)
                    });
                    let added_k = added / 4;
                    if let Some(m) = self.melds[a]
                        .iter_mut()
                        .find(|m| m.meld_type == MeldType::Pon && m.tiles[0] / 4 == added_k)
                    {
                        m.meld_type = MeldType::Kakan;
                        let used = m.tiles.clone();
                        m.tiles.push(added);
                        m.tiles.sort_unstable();
                        self.kyoku.kakan(a, added, &used);
                    }
                    self.last_discard_actor = Some(a);
                    self.last_discard_tile = Some(added);
                }
            }
            "dora" => {
                if self.doras.len() < 5 {
                    if let Some(dm) = ev.dora_marker.as_deref() {
                        if let Some((k, r)) = parse_tile(dm) {
                            let id = id_of_tile(k, r);
                            self.doras.push(id);
                            self.kyoku.dora(id);
                        }
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    fn is_waiting_on(&self, seat: usize, kind: usize) -> bool {
        if self.hands[seat].len() % 3 != 1 {
            return false;
        }
        let mut h = counts_of(&self.hands[seat]);
        if h[kind] >= 4 {
            return false;
        }
        let sets = 4usize.saturating_sub(self.melds[seat].len());
        let hs = HandShanten::new(&h, sets);
        if hs.shanten() != 0 {
            return false;
        }
        h[kind] += 1;
        HandShanten::new(&h, sets).shanten() == -1
    }

    fn is_furiten(&self, seat: usize) -> bool {
        if self.furiten_temp[seat] || self.furiten_riichi[seat] {
            return true;
        }
        let h = counts_of(&self.hands[seat]);
        let sets = 4usize.saturating_sub(self.melds[seat].len());
        let hs = HandShanten::new(&h, sets);
        if hs.shanten() != 0 {
            return false;
        }
        let waits = hs.lowering_draws((1u64 << 34) - 1);
        for &d in &self.discards[seat] {
            if (waits >> (d / 4)) & 1 != 0 {
                return true;
            }
        }
        false
    }

    fn can_win(&self, seat: usize, win_id: u8, tsumo: bool, chankan: bool) -> bool {
        let mut tiles = self.hands[seat].clone();
        if tsumo {
            if let Some(pos) = tiles.iter().position(|&t| t == win_id) {
                tiles.swap_remove(pos);
            } else {
                return false;
            }
        }
        let counts = counts_of(&tiles);
        let akas = tiles.iter().filter(|&&t| red_of(t).is_some()).count() as u8;
        let wind = Wind::from((seat as u8 + 4 - self.oya) % 4);
        let round = Wind::from(self.round_wind);
        let cond = Conditions {
            tsumo,
            riichi: self.riichi[seat],
            double_riichi: self.double_riichi[seat],
            ippatsu: self.ippatsu[seat],
            haitei: tsumo && self.live == 0 && !self.rinshan,
            houtei: !tsumo && self.live == 0 && !chankan,
            rinshan: tsumo && self.rinshan,
            chankan,
            tsumo_first_turn: tsumo && self.first_turn_ok[seat],
            player_wind: wind,
            round_wind: round,
            ..Default::default()
        };
        let ev = HandEvaluator::new(Vec::new(), self.melds[seat].clone());
        ev.verdict(&counts, akas, win_id, &self.doras, &cond).is_some()
    }

    pub fn legal_own_turn(&self, seat: usize, after_call: bool) -> Vec<Action> {
        let mut out = Vec::new();
        let hand = &self.hands[seat];
        let drawn = if after_call { None } else { self.drawn };

        // Tsumo
        if let Some(d) = drawn {
            if self.can_win(seat, d, true, false) {
                out.push(Action::new(ActionType::Tsumo, Some(d), vec![], Some(seat as u8)));
            }
        }

        if self.riichi[seat] {
            if let Some(d) = drawn {
                out.push(Action::new(ActionType::Discard, Some(d), vec![], Some(seat as u8)));
                // Wait-preserving Ankan while in riichi
                if self.live > 0 && self.total_kans < 4 {
                    let dk = d / 4;
                    let cnt_dk = hand.iter().filter(|&&t| t / 4 == dk).count();
                    if cnt_dk == 4 {
                        let mut h13 = counts_of(hand);
                        h13[usize::from(dk)] -= 1;
                        let sets = 4usize.saturating_sub(self.melds[seat].len());
                        let w_before = HandShanten::new(&h13, sets).lowering_draws((1u64 << 34) - 1);
                        let mut h10 = counts_of(hand);
                        h10[usize::from(dk)] = 0;
                        let hs_after = HandShanten::new(&h10, sets.saturating_sub(1));
                        if hs_after.shanten() == 0 {
                            let w_after = hs_after.lowering_draws((1u64 << 34) - 1);
                            if w_before == w_after && w_before != 0 {
                                let cons: Vec<u8> = hand.iter().copied().filter(|&t| t / 4 == dk).collect();
                                out.push(Action::new(ActionType::Ankan, Some(cons[0]), cons, Some(seat as u8)));
                            }
                        }
                    }
                }
            }
            return out;
        }

        // Discards (respecting kuikae after call)
        let forbidden = if after_call { self.kuikae_mask[seat] } else { 0 };
        let mut seen_slot = 0u64;
        for &t in hand {
            let k = usize::from(t / 4);
            if (forbidden >> k) & 1 != 0 {
                continue;
            }
            let s = slot_of(t);
            // Prefer drawn tile id for this slot if drawn has the same slot
            if (seen_slot >> s) & 1 != 0 {
                continue;
            }
            seen_slot |= 1u64 << s;
            let pick_id = if drawn.is_some_and(|d| slot_of(d) == s) {
                drawn.unwrap()
            } else {
                t
            };
            out.push(Action::new(ActionType::Discard, Some(pick_id), vec![], Some(seat as u8)));
        }

        // Riichi
        let menzen = !self.kyoku.opened[seat];
        if !after_call && menzen && self.scores[seat] >= 1000 && self.live >= 4 {
            let h = counts_of(hand);
            let sets = 4usize.saturating_sub(self.melds[seat].len());
            let mut can_riichi = false;
            for k in 0..34 {
                if h[k] == 0 {
                    continue;
                }
                let mut h13 = h;
                h13[k] -= 1;
                let hs = HandShanten::new(&h13, sets);
                if hs.shanten() == 0 {
                    let open = (0..34).filter(|&w| h13[w] < 4).fold(0u64, |m, w| m | (1u64 << w));
                    if hs.lowering_draws(open) != 0 {
                        can_riichi = true;
                        break;
                    }
                }
            }
            if can_riichi {
                out.push(Action::new(ActionType::Riichi, None, vec![], Some(seat as u8)));
            }
        }

        // Ankan & Kakan
        if !after_call && self.live > 0 && self.total_kans < 4 {
            let h = counts_of(hand);
            for k in 0..34u8 {
                if h[usize::from(k)] == 4 {
                    let cons: Vec<u8> = hand.iter().copied().filter(|&t| t / 4 == k).collect();
                    out.push(Action::new(ActionType::Ankan, Some(cons[0]), cons, Some(seat as u8)));
                }
            }
            for m in &self.melds[seat] {
                if m.meld_type == MeldType::Pon {
                    let k = m.tiles[0] / 4;
                    if let Some(&t) = hand.iter().find(|&&x| x / 4 == k) {
                        out.push(Action::new(ActionType::Kakan, Some(t), m.tiles.clone(), Some(seat as u8)));
                    }
                }
            }
        }

        // Kyushu kyuhai
        if !after_call && self.first_turn_ok[seat] {
            let h = counts_of(hand);
            let yao_types = YAOCHU.iter().filter(|&&k| h[k] > 0).count();
            if yao_types >= 9 {
                out.push(Action::new(ActionType::KyushuKyuhai, None, vec![], Some(seat as u8)));
            }
        }

        out
    }

    pub fn legal_reaction(&self, seat: usize, from: usize, tile_id: u8, chankan: bool) -> Vec<Action> {
        let mut out = Vec::new();
        let hand = &self.hands[seat];
        let k = usize::from(tile_id / 4);

        // Ron
        if !self.is_furiten(seat) && self.can_win(seat, tile_id, false, chankan) {
            out.push(Action::new(ActionType::Ron, Some(tile_id), vec![], Some(seat as u8)));
        }

        if !chankan && !self.riichi[seat] && self.live > 0 {
            // Pon & Daiminkan
            let matching: Vec<u8> = hand.iter().copied().filter(|&t| usize::from(t / 4) == k).collect();
            if matching.len() >= 2 {
                let red_t = matching.iter().copied().find(|&t| red_of(t).is_some());
                let blacks: Vec<u8> = matching.iter().copied().filter(|&t| red_of(t).is_none()).collect();
                if blacks.len() >= 2 {
                    out.push(Action::new(ActionType::Pon, Some(tile_id), vec![blacks[0], blacks[1]], Some(seat as u8)));
                }
                if let (Some(r), Some(&b)) = (red_t, blacks.first()) {
                    out.push(Action::new(ActionType::Pon, Some(tile_id), vec![r, b], Some(seat as u8)));
                }
                if matching.len() >= 3 && self.total_kans < 4 {
                    out.push(Action::new(
                        ActionType::Daiminkan,
                        Some(tile_id),
                        matching[..3].to_vec(),
                        Some(seat as u8),
                    ));
                }
            }

            // Chi (kamicha only, number tiles)
            if seat == (from + 1) % 4 && k < 27 {
                let suit_base = (k / 9) * 9;
                let n = k % 9;
                let patterns: &[(isize, isize)] = &[(-2, -1), (-1, 1), (1, 2)];
                for &(d1, d2) in patterns {
                    let n1 = n as isize + d1;
                    let n2 = n as isize + d2;
                    if !(0..=8).contains(&n1) || !(0..=8).contains(&n2) {
                        continue;
                    }
                    let k1 = suit_base + n1 as usize;
                    let k2 = suit_base + n2 as usize;
                    let c1: Vec<u8> = hand.iter().copied().filter(|&t| usize::from(t / 4) == k1).collect();
                    let c2: Vec<u8> = hand.iter().copied().filter(|&t| usize::from(t / 4) == k2).collect();
                    if c1.is_empty() || c2.is_empty() {
                        continue;
                    }
                    // Check kuikae: must leave at least 1 non-forbidden tile in hand
                    let mut forbid = 1u64 << k;
                    if d1 == 1 && d2 == 2 && n + 3 <= 8 {
                        forbid |= 1u64 << (suit_base + n + 3);
                    } else if d1 == -2 && d2 == -1 && n >= 3 {
                        forbid |= 1u64 << (suit_base + n - 3);
                    }
                    let mut rem = counts_of(hand);
                    rem[k1] -= 1;
                    rem[k2] -= 1;
                    let has_discard = (0..34).any(|tk| rem[tk] > 0 && ((forbid >> tk) & 1 == 0));
                    if !has_discard {
                        continue;
                    }
                    // Distinct red / non-red variants
                    let pick_one = |xs: &[u8]| -> Vec<u8> {
                        let mut v = Vec::new();
                        if let Some(&b) = xs.iter().find(|&&t| red_of(t).is_none()) {
                            v.push(b);
                        }
                        if let Some(&r) = xs.iter().find(|&&t| red_of(t).is_some()) {
                            v.push(r);
                        }
                        v
                    };
                    for t1 in pick_one(&c1) {
                        for t2 in pick_one(&c2) {
                            out.push(Action::new(ActionType::Chi, Some(tile_id), vec![t1, t2], Some(seat as u8)));
                        }
                    }
                }
            }
        }

        if !out.is_empty() {
            out.push(Action::new(ActionType::Pass, None, vec![], Some(seat as u8)));
        }
        out
    }

    /// Build PxR feature arrays for one decision and run `PxrWeights::eval_decision`.
    pub fn eval_decision(
        &mut self,
        weights: &PxrWeights,
        seat: usize,
        legal: &[Action],
    ) -> Result<(u128, PolicyEvalOut), String> {
        self.sync_reader(weights);
        let mask = actions::mask_for(&self.hands[seat], self.melds[seat].len(), legal)?;
        let view = View::new(self, &self.kyoku, seat, legal, mask);
        let nt = view.transitions();
        let layout = Layout::new(Sizes { m: 1, u: 1, e: 0, t: nt });
        let mut buf = vec![0u64; (layout.bytes + 7) / 8 + 1];
        let out = unsafe { Out::new(buf.as_mut_ptr().cast(), &layout) };
        unsafe {
            view.write(&out, 0, 0, 0)?;
        }

        let dora_mask: [u8; 34] = core::array::from_fn(|k| u8::from((self.kyoku.sched.dora >> k) & 1 != 0));
        let (rows, dp_rows, dp_hand, own_static, glob_pre, seat5, react, react_hv, react_eff, eff_after, hand_rel, t_rows, t_eff, t_row, t_slot, legal_arr, own_arr, vis_arr, melds_arr, live_val, drawn_val, dkind_val) = unsafe {
            let mut l121 = [0u8; N_ACTIONS];
            l121.copy_from_slice(out.at(b::LEGAL, 0));
            let mut o34 = [0u8; 34];
            o34.copy_from_slice(out.at(b::OWN, 0));
            let mut v34 = [0u8; 34];
            v34.copy_from_slice(out.at(b::VIS, 0));
            let mut m3 = [0u8; 3];
            m3.copy_from_slice(out.at(b::MELDS, 0));
            let live = out.at(b::LIVE, 0)[0];
            let drawn = out.at(b::DRAWN, 0)[0];
            let dkind = out.at(b::DKIND, 0)[0];
            let mut tr_vec = Vec::with_capacity(nt * 21);
            let mut te_vec = Vec::with_capacity(nt * 34);
            let mut trow_vec = Vec::with_capacity(nt);
            let mut tslot_vec = Vec::with_capacity(nt);
            for i in 0..nt {
                tr_vec.extend_from_slice(out.at(b::T_ROWS, i));
                te_vec.extend_from_slice(out.at(b::T_EFF, i));
                trow_vec.push(out.at(b::T_ROW, i)[0]);
                tslot_vec.push(out.at(b::T_SLOT, i)[0]);
            }
            (
                out.at(b::ROWS, 0).to_vec(),
                out.at(b::DP_ROWS, 0).to_vec(),
                out.at(b::DP_HAND, 0).to_vec(),
                out.at(b::OWN_STATIC, 0).to_vec(),
                out.at(b::GLOB_PRE, 0).to_vec(),
                out.at(b::SEAT5, 0).to_vec(),
                out.at(b::REACT, 0).to_vec(),
                out.at(b::REACT_HV, 0).to_vec(),
                out.at(b::REACT_EFF, 0).to_vec(),
                out.at(b::EFF_AFTER, 0).to_vec(),
                out.at(b::HAND_REL, 0).to_vec(),
                tr_vec,
                te_vec,
                trow_vec,
                tslot_vec,
                l121,
                o34,
                v34,
                m3,
                live,
                drawn,
                dkind,
            )
        };

        let inp = DecisionInput {
            ctx: &self.kyoku.ctx,
            n_cells: self.kyoku.sched.n,
            ci: &self.kyoku.sched.ci,
            kc: &self.kyoku.sched.kc,
            taker: &self.kyoku.sched.taker,
            take_step: &self.kyoku.sched.take_step,
            riichi: &self.kyoku.sched.riichi,
            meld_k: &self.kyoku.sched.meld_k,
            meld_t: &self.kyoku.sched.meld_t,
            meld_f: &self.kyoku.sched.meld_f,
            dora: &dora_mask,
            observer: seat,
            own: &own_arr,
            vis: &vis_arr,
            live: live_val,
            drawn: drawn_val,
            dkind: dkind_val,
            melds_opp: melds_arr,
            legal: &legal_arr,
            rows: &rows,
            dp_rows: &dp_rows,
            dp_hand: &dp_hand,
            own_static: &own_static,
            glob_pre: &glob_pre,
            seat5: &seat5,
            react: &react,
            react_hv: &react_hv,
            react_eff: &react_eff,
            eff_after: &eff_after,
            hand_rel: &hand_rel,
            t_rows: &t_rows,
            t_eff: &t_eff,
            t_row: &t_row,
            t_slot: &t_slot,
        };
        Ok((mask, weights.eval_decision(&self.reader, &inp)))
    }
}
