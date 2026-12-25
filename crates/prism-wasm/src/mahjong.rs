//! Complete 4P & 3P Riichi Mahjong engine for Epsilon-Prism browser inference:
//! - Tile encoding (34 tile kinds + red fives)
//! - Exact shanten / ukeire / waits (standard, chiitoitsu, kokushi)
//! - Exact yaku / han / fu / base points scorer (dama & riichi, ron & tsumo, plain & red)
//! - Tenhou settlement, rank utility, progression & score ladder
//! - MJAI round replay & legal action enumeration

use serde::{Deserialize, Serialize};

pub const KINDS: usize = 34;
pub const TON: usize = 27;
pub const NAN: usize = 28;
pub const SHA: usize = 29;
pub const PEI: usize = 30;
pub const HAKU: usize = 31;
pub const HATSU: usize = 32;
pub const CHUN: usize = 33;

pub const TERMS_HONORS_MASK: u64 = (1 << 0)
    | (1 << 8)
    | (1 << 9)
    | (1 << 17)
    | (1 << 18)
    | (1 << 26)
    | (1 << 27)
    | (1 << 28)
    | (1 << 29)
    | (1 << 30)
    | (1 << 31)
    | (1 << 32)
    | (1 << 33);

pub const ALL_KINDS_4P: u64 = (1u64 << 34) - 1;
pub const ALL_KINDS_3P: u64 =
    ALL_KINDS_4P & !((1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 6) | (1 << 7));

pub fn parse_tile(s: &str) -> Option<(usize, bool)> {
    let s = s.trim();
    match s {
        "E" => return Some((27, false)),
        "S" => return Some((28, false)),
        "W" => return Some((29, false)),
        "N" => return Some((30, false)),
        "P" => return Some((31, false)),
        "F" => return Some((32, false)),
        "C" => return Some((33, false)),
        "5mr" | "0m" => return Some((4, true)),
        "5pr" | "0p" => return Some((13, true)),
        "5sr" | "0s" => return Some((22, true)),
        _ => {}
    }
    let b = s.as_bytes();
    if b.len() == 2 && b[0] >= b'1' && b[0] <= b'9' {
        let n = (b[0] - b'1') as usize;
        let suit = match b[1] {
            b'm' => 0,
            b'p' => 1,
            b's' => 2,
            _ => return None,
        };
        return Some((suit * 9 + n, false));
    }
    None
}

pub fn tile_str(kind: usize, red: bool) -> String {
    if red {
        return match kind {
            4 => "5mr".into(),
            13 => "5pr".into(),
            22 => "5sr".into(),
            _ => tile_str(kind, false),
        };
    }
    if kind >= 27 {
        return ["E", "S", "W", "N", "P", "F", "C"][kind - 27].into();
    }
    let suit = ['m', 'p', 's'][kind / 9];
    format!("{}{}", (kind % 9) + 1, suit)
}

pub fn dora_next(indicator: usize, is_3p: bool) -> usize {
    if indicator < 27 {
        let suit = indicator / 9;
        let n = indicator % 9;
        if is_3p && suit == 0 {
            return if n == 0 { 8 } else { 0 };
        }
        return suit * 9 + (n + 1) % 9;
    }
    if indicator < 31 {
        return 27 + (indicator - 27 + 1) % 4;
    }
    31 + (indicator - 31 + 1) % 3
}

#[inline]
pub fn is_red_kind(kind: usize, is_3p: bool) -> bool {
    if is_3p {
        kind == 13 || kind == 22
    } else {
        kind == 4 || kind == 13 || kind == 22
    }
}

#[inline]
pub fn red_suit_bit(kind: usize) -> u8 {
    match kind {
        4 => 1,
        13 => 2,
        22 => 4,
        _ => 0,
    }
}

#[inline]
pub fn is_terminal_or_honor(kind: usize) -> bool {
    (TERMS_HONORS_MASK & (1u64 << kind)) != 0
}

#[inline]
pub fn is_simple(kind: usize) -> bool {
    kind < 27 && {
        let n = kind % 9;
        n >= 1 && n <= 7
    }
}

#[inline]
pub fn is_green(kind: usize) -> bool {
    matches!(kind, 19 | 20 | 21 | 23 | 25 | 32)
}

// =========================================================================
// Hand Shape: Exact Shanten (Standard + Chiitoitsu + Kokushi) & Ukeire/Waits
// =========================================================================

#[derive(Debug, Clone, Copy)]
pub struct ShapeResult {
    pub shanten: i32,
    pub standard: i32,
    pub chiitoi: i32,
    pub kokushi: i32,
    pub ukeire: u64,
    pub waits: u64,
}

/// Exact standard-form shanten for `counts[34]` with `melds` fixed open/closed melds (0..4).
pub fn standard_shanten(counts: &[u8; 34], melds: usize) -> i32 {
    let mut best = 8i32;

    // Precompute suit combinations: for each suit, find all achievable (sets, taatsu) pairs
    // where sets <= 4-melds. Use fast DFS per suit.
    fn suit_dfs(
        c: &mut [u8; 9],
        pos: usize,
        sets: i32,
        taatsu: i32,
        out: &mut [(i32, i32); 16],
        out_len: &mut usize,
    ) {
        let mut p = pos;
        while p < 9 && c[p] == 0 {
            p += 1;
        }
        if p == 9 {
            // Record maximal taatsu for this set count
            for i in 0..*out_len {
                if out[i].0 == sets {
                    if taatsu > out[i].1 {
                        out[i].1 = taatsu;
                    }
                    return;
                }
            }
            if *out_len < 16 {
                out[*out_len] = (sets, taatsu);
                *out_len += 1;
            }
            return;
        }
        // Try triplet
        if c[p] >= 3 {
            c[p] -= 3;
            suit_dfs(c, p, sets + 1, taatsu, out, out_len);
            c[p] += 3;
        }
        // Try sequence
        if p <= 6 && c[p] >= 1 && c[p + 1] >= 1 && c[p + 2] >= 1 {
            c[p] -= 1;
            c[p + 1] -= 1;
            c[p + 2] -= 1;
            suit_dfs(c, p, sets + 1, taatsu, out, out_len);
            c[p] += 1;
            c[p + 1] += 1;
            c[p + 2] += 1;
        }
        // Try pair as taatsu
        if c[p] >= 2 {
            c[p] -= 2;
            suit_dfs(c, p, sets, taatsu + 1, out, out_len);
            c[p] += 2;
        }
        // Try ryanmen/penchan taatsu
        if p <= 7 && c[p] >= 1 && c[p + 1] >= 1 {
            c[p] -= 1;
            c[p + 1] -= 1;
            suit_dfs(c, p, sets, taatsu + 1, out, out_len);
            c[p] += 1;
            c[p + 1] += 1;
        }
        // Try kanchan taatsu
        if p <= 6 && c[p] >= 1 && c[p + 2] >= 1 {
            c[p] -= 1;
            c[p + 2] -= 1;
            suit_dfs(c, p, sets, taatsu + 1, out, out_len);
            c[p] += 1;
            c[p + 2] += 1;
        }
        // Skip single tile
        let saved = c[p];
        c[p] = 0;
        suit_dfs(c, p + 1, sets, taatsu, out, out_len);
        c[p] = saved;
    }

    let eval_no_pair = |c: &[u8; 34], has_pair: bool| -> i32 {
        let mut h_sets = melds as i32;
        let mut h_taatsu = 0i32;
        for k in 27..34 {
            if c[k] >= 3 {
                h_sets += 1;
            } else if c[k] == 2 {
                h_taatsu += 1;
            }
        }
        let mut s_opts = [[(0i32, 0i32); 16]; 3];
        let mut s_lens = [0usize; 3];
        for s in 0..3 {
            let mut arr = [0u8; 9];
            arr.copy_from_slice(&c[s * 9..(s + 1) * 9]);
            suit_dfs(&mut arr, 0, 0, 0, &mut s_opts[s], &mut s_lens[s]);
        }
        let mut best_local = 8i32;
        let need_sets = 4i32;
        for i0 in 0..s_lens[0] {
            let (m0, t0) = s_opts[0][i0];
            for i1 in 0..s_lens[1] {
                let (m1, t1) = s_opts[1][i1];
                for i2 in 0..s_lens[2] {
                    let (m2, t2) = s_opts[2][i2];
                    let m = h_sets + m0 + m1 + m2;
                    let t = (h_taatsu + t0 + t1 + t2).min(need_sets - m);
                    let sh = 8 - 2 * m - t - if has_pair { 1 } else { 0 };
                    if sh < best_local {
                        best_local = sh;
                    }
                }
            }
        }
        best_local
    };

    best = best.min(eval_no_pair(counts, false));
    let mut work = *counts;
    for k in 0..34 {
        if work[k] >= 2 {
            work[k] -= 2;
            let sh = eval_no_pair(&work, true);
            if sh < best {
                best = sh;
            }
            work[k] += 2;
        }
    }
    best
}

pub fn chiitoi_shanten(counts: &[u8; 34]) -> i32 {
    let mut pairs = 0i32;
    let mut kinds = 0i32;
    for &c in counts {
        if c >= 1 {
            kinds += 1;
        }
        if c >= 2 {
            pairs += 1;
        }
    }
    6 - pairs + (7 - kinds).max(0)
}

pub fn kokushi_shanten(counts: &[u8; 34]) -> i32 {
    const YAOC: [usize; 13] = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
    let mut uniq = 0i32;
    let mut has_pair = false;
    for &k in &YAOC {
        if counts[k] >= 1 {
            uniq += 1;
            if counts[k] >= 2 {
                has_pair = true;
            }
        }
    }
    13 - uniq - if has_pair { 1 } else { 0 }
}

pub fn min_shanten(counts: &[u8; 34], melds: usize) -> (i32, i32, i32, i32) {
    let std_sh = standard_shanten(counts, melds);
    if melds == 0 {
        let ch = chiitoi_shanten(counts);
        let ko = kokushi_shanten(counts);
        (std_sh.min(ch).min(ko), std_sh, ch, ko)
    } else {
        (std_sh, std_sh, 0, 0)
    }
}

pub fn analyze_shape(
    counts: &[u8; 34],
    melds: usize,
    possible_mask: u64,
    is_3p: bool,
) -> ShapeResult {
    let (sh, std_sh, ch, ko) = min_shanten(counts, melds);
    let mut ukeire = 0u64;
    let allowed = possible_mask & if is_3p { ALL_KINDS_3P } else { ALL_KINDS_4P };
    let mut work = *counts;
    for k in 0..34 {
        let bit = 1u64 << k;
        if (allowed & bit) == 0 || work[k] >= 4 {
            continue;
        }
        work[k] += 1;
        let (nsh, _, _, _) = min_shanten(&work, melds);
        work[k] -= 1;
        if nsh < sh {
            ukeire |= bit;
        }
    }
    let waits = if sh == 0 { ukeire } else { 0 };
    ShapeResult {
        shanten: sh.max(0),
        standard: std_sh.max(0),
        chiitoi: ch.max(0),
        kokushi: ko.max(0),
        ukeire,
        waits,
    }
}

// =========================================================================
// Meld & Action representation
// =========================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MeldType {
    Chi = 0,
    Pon = 1,
    Daiminkan = 2,
    Ankan = 3,
    Kakan = 4,
}

impl MeldType {
    pub fn is_kan(self) -> bool {
        matches!(self, MeldType::Daiminkan | MeldType::Ankan | MeldType::Kakan)
    }
    pub fn is_open(self) -> bool {
        !matches!(self, MeldType::Ankan)
    }
    pub fn size(self) -> usize {
        if self.is_kan() { 4 } else { 3 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AkaSource {
    None = 0,
    CalledTile = 1,
    ConsumedHandTile = 2,
    AddedKanTile = 3,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Meld {
    pub mtype: MeldType,
    pub base: usize,
    pub called: usize,
    /// Relative source from owner: 0=None, 1=Shimocha, 2=Toimen(4P), 3=Kamicha
    pub rel_source: u8,
    pub aka: AkaSource,
}

impl Meld {
    pub fn kinds_mask(&self) -> u64 {
        if self.mtype == MeldType::Chi {
            (1u64 << self.base) | (1u64 << (self.base + 1)) | (1u64 << (self.base + 2))
        } else {
            1u64 << self.base
        }
    }
    pub fn has_red(&self) -> bool {
        self.aka != AkaSource::None
    }
    pub fn tiles(&self) -> Vec<usize> {
        match self.mtype {
            MeldType::Chi => vec![self.base, self.base + 1, self.base + 2],
            MeldType::Pon => vec![self.base; 3],
            _ => vec![self.base; 4],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionType {
    Dahai = 0,
    Chi = 1,
    Pon = 2,
    Daiminkan = 3,
    Ankan = 4,
    Kakan = 5,
    RiichiDahai = 6,
    TsumoAgari = 7,
    RonAgari = 8,
    Pass = 9,
    KyushuKyuhai = 10,
    Nuki = 11,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TileSelection {
    NotApplicable = 0,
    NonAka = 1,
    Aka = 2,
    Tsumogiri = 3,
    TsumogiriAka = 4,
}

impl TileSelection {
    pub fn red(self) -> bool {
        matches!(self, TileSelection::Aka | TileSelection::TsumogiriAka)
    }
    pub fn tsumogiri(self) -> bool {
        matches!(self, TileSelection::Tsumogiri | TileSelection::TsumogiriAka)
    }
    pub fn discard(red: bool, tsumogiri: bool) -> Self {
        match (red, tsumogiri) {
            (false, false) => Self::NonAka,
            (true, false) => Self::Aka,
            (false, true) => Self::Tsumogiri,
            (true, true) => Self::TsumogiriAka,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LegalAction {
    pub atype: ActionType,
    pub tile: usize, // primary tile (or base for chi)
    pub base: usize, // for chi: lowest tile of run
    pub selection: TileSelection,
}

impl LegalAction {
    pub fn to_action_str(&self, called_tile: Option<usize>, is_3p: bool) -> String {
        let _ = is_3p;
        match self.atype {
            ActionType::Dahai => tile_str(self.tile, self.selection.red()),
            ActionType::RiichiDahai => format!("riichi:{}", tile_str(self.tile, self.selection.red())),
            ActionType::Chi => {
                let ct = called_tile.unwrap_or(self.tile);
                let mut parts = Vec::new();
                for k in self.base..self.base + 3 {
                    if k == ct {
                        continue;
                    }
                    let red = self.selection.red() && matches!(k, 4 | 13 | 22);
                    parts.push(tile_str(k, red));
                }
                format!("chi:{}", parts.join(""))
            }
            ActionType::Pon => {
                let t0 = tile_str(self.tile, self.selection.red());
                let t1 = tile_str(self.tile, false);
                format!("pon:{t0}{t1}")
            }
            ActionType::Daiminkan => format!("kan:{}", tile_str(self.tile, false)),
            ActionType::Ankan => format!("ankan:{}", tile_str(self.tile, false)),
            ActionType::Kakan => format!("kakan:{}", tile_str(self.tile, self.selection.red())),
            ActionType::TsumoAgari => "tsumo".into(),
            ActionType::RonAgari => "ron".into(),
            ActionType::Pass => "skip".into(),
            ActionType::KyushuKyuhai => "kyushu".into(),
            ActionType::Nuki => "kita".into(),
        }
    }

    pub fn category(&self) -> &'static str {
        match self.atype {
            ActionType::Dahai => "discard",
            ActionType::RiichiDahai => "riichi",
            ActionType::Chi | ActionType::Pon | ActionType::Daiminkan | ActionType::Ankan | ActionType::Kakan | ActionType::Pass => "call",
            ActionType::TsumoAgari | ActionType::RonAgari => "agari",
            ActionType::Nuki => "kita",
            ActionType::KyushuKyuhai => "other",
        }
    }
}

// =========================================================================
// Exact Riichi Mahjong Win Scorer (Yaku, Han, Fu, Base Points, Settlement)
// =========================================================================

#[derive(Debug, Clone, Copy, Default)]
pub struct WinScore {
    pub han: i32,
    pub fu: i32,
    pub yakuman: i32,
    pub base: i32,
}

impl WinScore {
    pub fn fu_code(self) -> usize {
        if self.yakuman > 0 || self.base == 0 {
            return 0;
        }
        match self.fu {
            20 => 1,
            25 => 2,
            f => (f.clamp(30, 110) / 10) as usize,
        }
    }
}

pub fn base_points(han: i32, fu: i32, yakuman: i32) -> i32 {
    if yakuman > 0 {
        return 8000 * yakuman;
    }
    if han <= 0 {
        return 0;
    }
    if han >= 13 {
        return 8000;
    }
    if han >= 11 {
        return 6000;
    }
    if han >= 8 {
        return 4000;
    }
    if han >= 6 {
        return 3000;
    }
    if han >= 5 {
        return 2000;
    }
    let b = fu * (1 << (han + 2));
    if b >= 2000 { 2000 } else { b }
}

#[derive(Debug, Clone, Copy)]
struct DecompMeld {
    is_seq: bool,
    base: usize,
    concealed: bool,
    is_kan: bool,
}

fn decompose_standard(
    c: &mut [u8; 34],
    pos: usize,
    acc: &mut Vec<DecompMeld>,
    out: &mut Vec<Vec<DecompMeld>>,
) {
    let mut p = pos;
    while p < 34 && c[p] == 0 {
        p += 1;
    }
    if p == 34 {
        out.push(acc.clone());
        return;
    }
    if c[p] >= 3 {
        c[p] -= 3;
        acc.push(DecompMeld {
            is_seq: false,
            base: p,
            concealed: true,
            is_kan: false,
        });
        decompose_standard(c, p, acc, out);
        acc.pop();
        c[p] += 3;
    }
    if p < 27 && (p % 9) <= 6 && c[p] >= 1 && c[p + 1] >= 1 && c[p + 2] >= 1 {
        c[p] -= 1;
        c[p + 1] -= 1;
        c[p + 2] -= 1;
        acc.push(DecompMeld {
            is_seq: true,
            base: p,
            concealed: true,
            is_kan: false,
        });
        decompose_standard(c, p, acc, out);
        acc.pop();
        c[p] += 1;
        c[p + 1] += 1;
        c[p + 2] += 1;
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ScoreParams {
    pub seat_wind: usize,
    pub round_wind: usize,
    pub riichi: u8, // 0=none, 1=riichi, 2=double_riichi
    pub ippatsu: bool,
    pub rinshan: bool,
    pub haitei: bool,
    pub chankan: bool,
    pub tsumo: bool,
    pub dora_count: i32, // indicators + red + nuki
}

pub fn score_win(
    hand_13: &[u8; 34],
    melds: &[Meld],
    win_tile: usize,
    params: ScoreParams,
) -> WinScore {
    let mut c14 = *hand_13;
    c14[win_tile] += 1;
    let menzen = melds.iter().all(|m| !m.mtype.is_open());

    // 1. Kokushi check
    if melds.is_empty() {
        const YAOC: [usize; 13] = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
        let mut ok = true;
        let mut pair_tile = 99;
        for &k in &YAOC {
            if c14[k] == 0 {
                ok = false;
                break;
            }
            if c14[k] == 2 {
                pair_tile = k;
            }
        }
        let total: u8 = c14.iter().sum();
        if ok && total == 14 && pair_tile < 34 {
            return WinScore {
                han: 0,
                fu: 0,
                yakuman: 1,
                base: 8000,
            };
        }
    }

    let mut best = WinScore::default();
    let consider = |best: &mut WinScore, cand: WinScore| {
        if cand.base > best.base || (cand.base == best.base && cand.han > best.han) {
            *best = cand;
        }
    };

    // Total tile counts including melds (for flush/all-honors/green/etc.)
    let mut all_c = c14;
    for m in melds {
        for k in m.tiles() {
            all_c[k] += 1;
        }
    }

    let mut suit_mask = 0u8;
    let mut has_honors = false;
    let mut all_simples = true;
    let mut all_terminals_honors = true;
    let mut all_terminals = true;
    let mut all_green = true;
    for k in 0..34 {
        if all_c[k] == 0 {
            continue;
        }
        if k < 27 {
            suit_mask |= 1 << (k / 9);
            if !is_simple(k) {
                all_simples = false;
            } else {
                all_terminals_honors = false;
                all_terminals = false;
            }
        } else {
            has_honors = true;
            all_simples = false;
            all_terminals = false;
        }
        if !is_green(k) {
            all_green = false;
        }
    }
    let single_suit = suit_mask.count_ones() == 1;
    let chinitsu = single_suit && !has_honors;
    let honitsu = single_suit && has_honors;
    let tsuuiisou = suit_mask == 0 && has_honors;

    // 2. Chiitoitsu check
    if melds.is_empty() {
        let pairs = c14.iter().filter(|&&x| x == 2).count();
        if pairs == 7 {
            if tsuuiisou {
                consider(
                    &mut best,
                    WinScore {
                        han: 0,
                        fu: 0,
                        yakuman: 1,
                        base: 8000,
                    },
                );
            } else {
                let mut han = 2;
                if params.riichi == 1 {
                    han += 1;
                } else if params.riichi == 2 {
                    han += 2;
                }
                if params.ippatsu {
                    han += 1;
                }
                if params.tsumo {
                    han += 1;
                }
                if params.haitei {
                    han += 1;
                }
                if all_simples {
                    han += 1;
                }
                if all_terminals_honors {
                    han += 2;
                }
                if chinitsu {
                    han += 6;
                } else if honitsu {
                    han += 3;
                }
                let tot_han = han + params.dora_count;
                consider(
                    &mut best,
                    WinScore {
                        han: tot_han,
                        fu: 25,
                        yakuman: 0,
                        base: base_points(tot_han, 25, 0),
                    },
                );
            }
        }
    }

    // 3. Standard 4-meld + 1-pair decompositions
    let open_melds: Vec<DecompMeld> = melds
        .iter()
        .map(|m| DecompMeld {
            is_seq: m.mtype == MeldType::Chi,
            base: m.base,
            concealed: !m.mtype.is_open(),
            is_kan: m.mtype.is_kan(),
        })
        .collect();

    for pair in 0..34 {
        if c14[pair] < 2 {
            continue;
        }
        let mut work = c14;
        work[pair] -= 2;
        let mut acc = Vec::new();
        let mut decomps = Vec::new();
        decompose_standard(&mut work, 0, &mut acc, &mut decomps);

        for closed_melds in decomps {
            // Try every way `win_tile` could have completed either the pair or one of the closed melds
            let mut wait_choices: Vec<Option<usize>> = Vec::new();
            if pair == win_tile {
                wait_choices.push(None);
            }
            for (idx, dm) in closed_melds.iter().enumerate() {
                if dm.is_seq {
                    if win_tile >= dm.base && win_tile <= dm.base + 2 {
                        wait_choices.push(Some(idx));
                    }
                } else if dm.base == win_tile {
                    wait_choices.push(Some(idx));
                }
            }

            for wc in wait_choices {
                let mut all_melds = closed_melds.clone();
                if let Some(wi) = wc {
                    if !params.tsumo {
                        all_melds[wi].concealed = false;
                    }
                }
                all_melds.extend_from_slice(&open_melds);

                // Count concealed triplets, dragons, winds, kans
                let mut concealed_triplets = 0;
                let mut total_triplets = 0;
                let mut total_kans = 0;
                let mut dragon_triplets = 0;
                let mut wind_triplets = 0;
                let mut seq_count = 0;
                for m in &all_melds {
                    if m.is_seq {
                        seq_count += 1;
                    } else {
                        total_triplets += 1;
                        if m.concealed {
                            concealed_triplets += 1;
                        }
                        if m.is_kan {
                            total_kans += 1;
                        }
                        if m.base >= 31 {
                            dragon_triplets += 1;
                        } else if m.base >= 27 {
                            wind_triplets += 1;
                        }
                    }
                }

                // Yakuman check
                let mut yakuman = 0;
                if concealed_triplets == 4 {
                    yakuman += 1; // Suuankou
                }
                if dragon_triplets == 3 {
                    yakuman += 1; // Daisangen
                }
                if wind_triplets == 4 || (wind_triplets == 3 && pair >= 27 && pair < 31) {
                    yakuman += 1; // Shousuushii / Daisuushii
                }
                if tsuuiisou {
                    yakuman += 1;
                }
                if all_terminals {
                    yakuman += 1; // Chinroutou
                }
                if all_green {
                    yakuman += 1; // Ryuuiisou
                }
                if total_kans == 4 {
                    yakuman += 1; // Suukantsu
                }
                if menzen && chinitsu {
                    // Chuuren poutou
                    let s = (pair / 9) * 9;
                    if c14[s] >= 3
                        && c14[s + 8] >= 3
                        && (1..8).all(|n| c14[s + n] >= 1)
                    {
                        yakuman += 1;
                    }
                }
                if yakuman > 0 {
                    consider(
                        &mut best,
                        WinScore {
                            han: 0,
                            fu: 0,
                            yakuman,
                            base: base_points(0, 0, yakuman),
                        },
                    );
                    continue;
                }

                // Wait type & Pinfu check
                let mut wait_fu = 0;
                let mut is_ryanmen = false;
                match wc {
                    None => {
                        wait_fu = 2; // Tanki
                    }
                    Some(wi) => {
                        let wm = &all_melds[wi];
                        if wm.is_seq {
                            let off = win_tile - wm.base;
                            let n_base = wm.base % 9;
                            if off == 1 {
                                wait_fu = 2; // Kanchan
                            } else if (off == 2 && n_base == 0) || (off == 0 && n_base == 6) {
                                wait_fu = 2; // Penchan
                            } else {
                                is_ryanmen = true;
                            }
                        }
                    }
                }
                let pair_is_yakuhai = pair >= 31
                    || pair == params.seat_wind
                    || pair == params.round_wind;
                let is_pinfu = menzen && seq_count == 4 && is_ryanmen && !pair_is_yakuhai;

                // Regular Yaku
                let mut yaku_han = 0;
                if params.riichi == 1 {
                    yaku_han += 1;
                } else if params.riichi == 2 {
                    yaku_han += 2;
                }
                if params.ippatsu {
                    yaku_han += 1;
                }
                if menzen && params.tsumo {
                    yaku_han += 1;
                }
                if is_pinfu {
                    yaku_han += 1;
                }
                if all_simples {
                    yaku_han += 1;
                }
                if params.rinshan {
                    yaku_han += 1;
                }
                if params.haitei {
                    yaku_han += 1;
                }
                if params.chankan {
                    yaku_han += 1;
                }
                // Yakuhai
                for m in &all_melds {
                    if !m.is_seq {
                        if m.base >= 31 {
                            yaku_han += 1;
                        }
                        if m.base == params.seat_wind {
                            yaku_han += 1;
                        }
                        if m.base == params.round_wind {
                            yaku_han += 1;
                        }
                    }
                }
                // Iipeikou / Ryanpeikou
                if menzen && seq_count >= 2 {
                    let mut seq_bases: Vec<usize> = all_melds
                        .iter()
                        .filter(|m| m.is_seq)
                        .map(|m| m.base)
                        .collect();
                    seq_bases.sort_unstable();
                    let mut dup_pairs = 0;
                    let mut i = 0;
                    while i + 1 < seq_bases.len() {
                        if seq_bases[i] == seq_bases[i + 1] {
                            dup_pairs += 1;
                            i += 2;
                        } else {
                            i += 1;
                        }
                    }
                    if dup_pairs == 2 {
                        yaku_han += 3;
                    } else if dup_pairs == 1 {
                        yaku_han += 1;
                    }
                }
                // Sanshoku doujun
                if seq_count >= 3 {
                    let mut mask_by_n = [0u8; 7];
                    for m in &all_melds {
                        if m.is_seq {
                            mask_by_n[m.base % 9] |= 1 << (m.base / 9);
                        }
                    }
                    if mask_by_n.iter().any(|&b| b == 7) {
                        yaku_han += if menzen { 2 } else { 1 };
                    }
                }
                // Ittsu
                if seq_count >= 3 {
                    let mut ittsu = [0u8; 3];
                    for m in &all_melds {
                        if m.is_seq {
                            let s = m.base / 9;
                            match m.base % 9 {
                                0 => ittsu[s] |= 1,
                                3 => ittsu[s] |= 2,
                                6 => ittsu[s] |= 4,
                                _ => {}
                            }
                        }
                    }
                    if ittsu.iter().any(|&b| b == 7) {
                        yaku_han += if menzen { 2 } else { 1 };
                    }
                }
                // Toitoi
                if total_triplets == 4 {
                    yaku_han += 2;
                }
                // Sanankou
                if concealed_triplets == 3 {
                    yaku_han += 2;
                }
                // Sankantsu
                if total_kans == 3 {
                    yaku_han += 2;
                }
                // Sanshoku doukou
                if total_triplets >= 3 {
                    let mut dmask = [0u8; 9];
                    for m in &all_melds {
                        if !m.is_seq && m.base < 27 {
                            dmask[m.base % 9] |= 1 << (m.base / 9);
                        }
                    }
                    if dmask.iter().any(|&b| b == 7) {
                        yaku_han += 2;
                    }
                }
                // Shousangen
                if dragon_triplets == 2 && pair >= 31 {
                    yaku_han += 2;
                }
                // Honroutou / Chanta / Junchan
                if all_terminals_honors {
                    yaku_han += 2;
                } else {
                    let pair_term = is_terminal_or_honor(pair);
                    let pair_pure_term = pair < 27 && (pair % 9 == 0 || pair % 9 == 8);
                    let all_have_th = pair_term
                        && all_melds.iter().all(|m| {
                            if m.is_seq {
                                m.base % 9 == 0 || m.base % 9 == 6
                            } else {
                                is_terminal_or_honor(m.base)
                            }
                        });
                    let all_have_t = pair_pure_term
                        && all_melds.iter().all(|m| {
                            if m.is_seq {
                                m.base % 9 == 0 || m.base % 9 == 6
                            } else {
                                m.base < 27 && (m.base % 9 == 0 || m.base % 9 == 8)
                            }
                        });
                    if all_have_t {
                        yaku_han += if menzen { 3 } else { 2 };
                    } else if all_have_th {
                        yaku_han += if menzen { 2 } else { 1 };
                    }
                }
                // Honitsu / Chinitsu
                if chinitsu {
                    yaku_han += if menzen { 6 } else { 5 };
                } else if honitsu {
                    yaku_han += if menzen { 3 } else { 2 };
                }

                if yaku_han == 0 {
                    continue;
                }

                // Fu calculation
                let fu = if is_pinfu && params.tsumo {
                    20
                } else {
                    let mut f = 20;
                    if menzen && !params.tsumo {
                        f += 10;
                    }
                    if params.tsumo && !is_pinfu {
                        f += 2;
                    }
                    f += wait_fu;
                    if pair >= 31 {
                        f += 2;
                    }
                    if pair == params.seat_wind {
                        f += 2;
                    }
                    if pair == params.round_wind {
                        f += 2;
                    }
                    for m in &all_melds {
                        if !m.is_seq {
                            let mut mf = if is_terminal_or_honor(m.base) { 4 } else { 2 };
                            if m.concealed {
                                mf *= 2;
                            }
                            if m.is_kan {
                                mf *= 4;
                            }
                            f += mf;
                        }
                    }
                    if !menzen && f == 20 {
                        f = 30;
                    }
                    ((f + 9) / 10) * 10
                };

                let tot_han = yaku_han + params.dora_count;
                consider(
                    &mut best,
                    WinScore {
                        han: tot_han,
                        fu,
                        yakuman: 0,
                        base: base_points(tot_han, fu, 0),
                    },
                );
            }
        }
    }

    best
}

// =========================================================================
// Tenhou Settlement, Placement, Progression, Rank Utility
// =========================================================================

#[inline]
pub fn ceil100(v: i32) -> i32 {
    ((v + 99) / 100) * 100
}

pub fn rank_utility(is_3p: bool, rank: usize) -> f32 {
    if is_3p {
        [1.0, 0.0, -1.0][rank]
    } else {
        [2.0 / 3.0, 1.0 / 3.0, 0.0, -1.0][rank]
    }
}

pub fn settlement_ron(
    is_3p: bool,
    base: i32,
    winner: usize,
    loser: usize,
    dealer: usize,
    honba: i32,
    deltas: &mut [i32],
) {
    deltas.fill(0);
    let seats = if is_3p { 3 } else { 4 };
    let mult = if winner == dealer { 6 } else { 4 };
    let pts = ceil100(base * mult) + honba * 100 * (seats as i32 - 1);
    deltas[winner] += pts;
    deltas[loser] -= pts;
}

pub fn settlement_tsumo(
    is_3p: bool,
    base: i32,
    winner: usize,
    dealer: usize,
    honba: i32,
    deltas: &mut [i32],
) {
    deltas.fill(0);
    let seats = if is_3p { 3 } else { 4 };
    let is_dealer = winner == dealer;
    let dealer_pay = ceil100(base * 2) + honba * 100;
    let child_pay = ceil100(base) + honba * 100;
    let mut gain = 0;
    for s in 0..seats {
        if s == winner {
            continue;
        }
        let pay = if is_dealer || s == dealer {
            dealer_pay
        } else {
            child_pay
        };
        deltas[s] -= pay;
        gain += pay;
    }
    deltas[winner] += gain;
}

pub fn placement_ranks(scores: &[i32]) -> [usize; 4] {
    let n = scores.len();
    let mut ranks = [0usize; 4];
    for i in 0..n {
        let mut r = 0;
        for j in 0..n {
            if scores[j] > scores[i] || (scores[j] == scores[i] && j < i) {
                r += 1;
            }
        }
        ranks[i] = r;
    }
    ranks
}

pub fn progression_finishes(
    is_3p: bool,
    east_only: bool,
    kyoku: usize, // 0-based (E1=0, S1=4 or 3 for 3P)
    scores: &[i32],
    dealer_continues: bool,
) -> bool {
    let seats = if is_3p { 3 } else { 4 };
    if scores.iter().any(|&s| s < 0) {
        return true; // Tobi
    }
    let last_round = if east_only { seats - 1 } else { 2 * seats - 1 };
    let final_round = if east_only { 2 * seats - 1 } else { 3 * seats - 1 };
    let target = if is_3p { 40_000 } else { 30_000 };
    if kyoku < last_round {
        return false;
    }
    let top = *scores.iter().max().unwrap_or(&0);
    if kyoku >= final_round {
        return !dealer_continues || top >= target;
    }
    if top < target {
        return false;
    }
    if dealer_continues {
        // Agariyame: dealer is strictly 1st (or tied 1st with earlier seat) and >= target
        let dealer = kyoku % seats;
        let ranks = placement_ranks(scores);
        return ranks[dealer] == 0;
    }
    true
}

// =========================================================================
// MJAI Event Deserialization & Round State Machine
// =========================================================================

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MjaiEvent {
    #[serde(rename = "type")]
    pub etype: String,
    pub actor: Option<usize>,
    pub target: Option<usize>,
    pub pai: Option<String>,
    pub consumed: Option<Vec<String>>,
    pub tsumogiri: Option<bool>,
    pub bakaze: Option<String>,
    pub kyoku: Option<usize>,
    pub honba: Option<usize>,
    pub kyotaku: Option<usize>,
    pub oya: Option<usize>,
    pub scores: Option<Vec<i32>>,
    pub tehais: Option<Vec<Vec<String>>>,
    pub dora_marker: Option<String>,
    pub deltas: Option<Vec<i32>>,
    pub reason: Option<String>,
}
