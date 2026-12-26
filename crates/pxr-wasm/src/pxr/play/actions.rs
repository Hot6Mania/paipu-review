//! The 121 action indices (pxr_mahjong.game.actions) of riichienv's actions: 0..36 discard, 37..73 riichi, 74..107
//! kan of a kind, 108 tsumo, 109 kyushu, 110 pass, 111 ron, 112 daiminkan, 113..118 chi, 119..120 pon.

use crate::rv::action::{Action, ActionType};

use crate::pxr::rules::shanten::HandShanten;
use crate::pxr::rules::tiles::Counts;

pub const N_ACTIONS: usize = 121;
pub const RIICHI0: usize = 37;
const KAN0: usize = 74;
const TSUMO: usize = 108;
const KYUSHU: usize = 109;
pub const PASS: usize = 110;
const RON: usize = 111;
const DAIMINKAN: usize = 112;
const CHI0: usize = 113;
const PON0: usize = 119;

/// riichienv's ids of the red 5m / 5p / 5s.
pub const RED_IDS: [u8; 3] = [16, 52, 88];

/// Which red five a 136 id is.
#[inline]
pub fn red_of(id: u8) -> Option<usize> {
    RED_IDS.iter().position(|&r| r == id)
}

/// The 37-slot index of a 136 id.
#[inline]
pub fn slot_of(id: u8) -> usize {
    red_of(id).map_or(usize::from(id / 4), |i| 34 + i)
}

fn red_used(a: &Action) -> usize {
    usize::from(a.consume_tiles.iter().any(|&t| red_of(t).is_some()))
}

/// The index of an action other than a riichi.
fn index_of(a: &Action) -> Option<usize> {
    let tile = || a.tile.ok_or(()).ok();
    Some(match a.action_type {
        ActionType::Discard => slot_of(tile()?),
        ActionType::Ankan | ActionType::Kakan => KAN0 + usize::from(tile()? / 4),
        ActionType::Chi => {
            let k = tile()? / 4;
            CHI0 + 2 * a.consume_tiles.iter().filter(|&&x| x / 4 < k).count() + red_used(a)
        }
        ActionType::Pon => PON0 + red_used(a),
        ActionType::Tsumo => TSUMO,
        ActionType::KyushuKyuhai => KYUSHU,
        ActionType::Pass => PASS,
        ActionType::Ron => RON,
        ActionType::Daiminkan => DAIMINKAN,
        ActionType::Riichi | ActionType::Kita => return None,
    })
}

/// Copies per kind of 136 ids.
pub fn counts_of(ids: &[u8]) -> Counts {
    let mut c = [0u8; 34];
    ids.iter().for_each(|&t| c[usize::from(t / 4)] += 1);
    c
}

/// The legal discard slots (bit s) after which the seat is tenpai, as yamawake's `is_tenpai` has it: a wait on the fifth copy of a kind held four
/// times in the hand is none, one on a kind whose copies are partly in the seat's melds is.
fn riichi_slots(hand: &[u8], melds: usize, legal: &[Action]) -> u64 {
    let hand = counts_of(hand);
    let (mut out, mut seen) = (0u64, 0u64);
    let tiles = legal
        .iter()
        .filter(|a| a.action_type == ActionType::Discard)
        .filter_map(|a| a.tile);
    for t in tiles {
        let (s, k) = (slot_of(t), usize::from(t / 4));
        if seen >> s & 1 != 0 {
            continue;
        }
        seen |= 1 << s;
        let mut h = hand;
        h[k] -= 1;
        let hs = HandShanten::new(&h, 4 - melds);
        if hs.shanten() != 0 {
            continue;
        }
        let open = (0..34).filter(|&w| h[w] < 4).fold(0u64, |m, w| m | 1 << w);
        if hs.lowering_draws(open) != 0 {
            out |= 1 << s;
        }
    }
    out
}

/// `mask_for` for a seat with the tiles `hand` (136 ids) and `melds` melds.
pub fn mask_for(hand: &[u8], melds: usize, legal: &[Action]) -> Result<u128, String> {
    let mut m = 0u128;
    for a in legal {
        if a.action_type == ActionType::Riichi {
            m |= u128::from(riichi_slots(hand, melds, legal)) << RIICHI0;
        } else {
            m |= 1 << index_of(a).ok_or_else(|| format!("no action index for {a:?}"))?;
        }
    }
    Ok(m)
}

/// The legal discard of a slot, the drawn copy first.
pub fn discard_of(legal: &[Action], slot: usize, drawn: Option<u8>) -> Option<&Action> {
    discard_at(legal, slot, drawn).map(|k| &legal[k])
}

/// `discard_of`'s place in `legal`.
pub fn discard_at(legal: &[Action], slot: usize, drawn: Option<u8>) -> Option<usize> {
    let picks = || {
        legal.iter().enumerate().filter(move |(_, a)| {
            a.action_type == ActionType::Discard && a.tile.is_some_and(|t| slot_of(t) == slot)
        })
    };
    let k = picks().find(|(_, a)| a.tile == drawn).or_else(|| picks().next());
    k.map(|(k, _)| k)
}

/// The engine's action of index i and, for a riichi, the slot of the discard to play next.
///
/// # Errors
/// Index i is not legal.
pub fn env_action(
    legal: &[Action],
    i: usize,
    drawn: Option<u8>,
) -> Result<(Action, Option<u8>), String> {
    pick(legal, i, drawn).map(|(k, then)| (legal[k].clone(), then))
}

/// `env_action`'s place in `legal`.
///
/// # Errors
/// As `env_action`.
pub fn pick(legal: &[Action], i: usize, drawn: Option<u8>) -> Result<(usize, Option<u8>), String> {
    let found = match i {
        0..RIICHI0 => discard_at(legal, i, drawn),
        RIICHI0..KAN0 => legal.iter().position(|a| a.action_type == ActionType::Riichi),
        _ => legal.iter().position(|a| index_of(a) == Some(i)),
    };
    let k = found.ok_or_else(|| format!("action {i} is not legal here: {legal:?}"))?;
    Ok((k, (RIICHI0..KAN0).contains(&i).then(|| (i - RIICHI0) as u8)))
}

/// What a seat plays without a choice, as its place in `legal`, else the mask of its legal actions (the order of
/// PxrPlayer.act_batch): the discard of slot `riichi` after its riichi declaration, its only legal action, or the one
/// index of the mask (none: the first action).  `hand`, `melds`: the seat's tiles (136 ids) and its melds; `drawn`:
/// the tile it has just drawn.
///
/// # Errors
/// An action the index space has no place for.
pub fn forced(
    legal: &[Action],
    riichi: Option<u8>,
    drawn: Option<u8>,
    hand: &[u8],
    melds: usize,
) -> Result<Result<usize, u128>, String> {
    if let Some(slot) = riichi {
        if let Some(k) = discard_at(legal, usize::from(slot), drawn) {
            return Ok(Ok(k));
        }
    }
    if let [a] = legal {
        if a.action_type != ActionType::Riichi {
            return Ok(Ok(0));
        }
    }
    let mask = mask_for(hand, melds, legal)?;
    Ok(match mask.count_ones() {
        0 => Ok(0),
        1 => Ok(pick(legal, mask.trailing_zeros() as usize, drawn)?.0),
        _ => Err(mask),
    })
}

