//! Shared input contract for Prism and PxR. Unknown hands and partial replays
//! are allowed. This checks storage limits, not the legality of a whole game.

use crate::{parse_tile, MjaiEvent};

fn tile(s: &str, players: usize) -> Result<usize, String> {
    let k = parse_tile(s).ok_or("Invalid MJAI tile")?.0 as usize;
    if players == 3 && (1..=7).contains(&k) {
        return Err("Invalid sanma tile".into());
    }
    Ok(k)
}

fn add(hand: &mut [u8; 34], s: &str, players: usize) -> Result<(), String> {
    if matches!(s, "?" | "back") {
        return Ok(());
    }
    let k = tile(s, players)?;
    if hand[k] >= 4 || hand.iter().sum::<u8>() >= 14 {
        return Err("Invalid MJAI hand".into());
    }
    hand[k] += 1;
    Ok(())
}

pub fn validate(events: &[MjaiEvent], seats: &[usize], players: usize) -> Result<(), String> {
    if !(3..=4).contains(&players)
        || events.is_empty()
        || events.len() > 1200
        || events[0].etype != "start_kyoku"
    {
        return Err("Expected a single MJAI round".into());
    }
    if seats.is_empty()
        || seats.len() > players
        || seats
            .iter()
            .enumerate()
            .any(|(i, &s)| s >= players || seats[..i].contains(&s))
    {
        return Err("Invalid review seats".into());
    }
    let mut hands = [[0u8; 34]; 4];
    let mut melds = [0; 4];
    let mut pons = [[false; 34]; 4];
    let mut accepted = [false; 4];
    let mut seat_discards = [0usize; 4];
    let (mut dora, mut kans, mut nuki, mut draws, mut discards) = (0, 0, 0, 0, 0);
    for (i, ev) in events.iter().enumerate() {
        let kind = ev.etype.as_str();
        if kind.is_empty()
            || kind.len() > 64
            || (i != 0 && kind == "start_kyoku")
            || ev.actor.is_some_and(|v| v >= players)
            || ev.target.is_some_and(|v| v >= players)
            || ev.oya.is_some_and(|v| v as usize >= players)
            || ev.kyoku.is_some_and(|v| !(1..=players).contains(&v))
            || ev.honba.is_some_and(|v| v as usize > 255)
            || ev.kyotaku.is_some_and(|v| v as usize > 255)
            || ev
                .scores
                .as_ref()
                .is_some_and(|v| v.len() > 4 || v.iter().any(|s| s.unsigned_abs() > 10_000_000))
            || ev.consumed.as_ref().is_some_and(|v| v.len() > 4)
        {
            return Err("Invalid round fields".into());
        }
        if let Some(rows) = &ev.tehais {
            if (i != 0 && !matches!(kind, "hora" | "ryukyoku")) || rows.len() > 4 {
                return Err("Invalid initial hands".into());
            }
            for (seat, row) in rows.iter().enumerate() {
                if row.len() > 14 || (seat >= players && !row.is_empty()) {
                    return Err("Invalid starting hand".into());
                }
                // End-of-round reveals are a separate snapshot.
                let mut shown = [0; 34];
                for t in row {
                    add(&mut shown, t, players)?;
                }
                if i == 0 {
                    hands[seat] = shown;
                }
            }
        }
        if matches!(kind, "start_kyoku" | "dora") {
            if let Some(marker) = &ev.dora_marker {
                tile(marker, players)?;
                dora += 1;
            }
            if dora > 5 {
                return Err("Too many dora indicators".into());
            }
        }
        if !matches!(
            kind,
            "tsumo"
                | "dahai"
                | "reach"
                | "reach_accepted"
                | "chi"
                | "pon"
                | "daiminkan"
                | "ankan"
                | "kakan"
                | "kita"
                | "nukidora"
        ) {
            continue;
        }
        let a = ev.actor.ok_or("Missing MJAI actor")?;
        let pai = || ev.pai.as_deref().ok_or("Missing MJAI tile");
        let hand = &mut hands[a];
        match kind {
            "tsumo" => {
                draws += 1;
                add(hand, pai()?, players)?;
            }
            "dahai" => {
                discards += 1;
                seat_discards[a] += 1;
                if seat_discards[a] > (if players == 3 { 67 } else { 86 }) {
                    return Err("Discard index exceeds event vocabulary".into());
                }
                let k = tile(pai()?, players)?;
                hand[k] = hand[k].saturating_sub(1);
            }
            "reach_accepted" => {
                if accepted[a] {
                    return Err("Repeated riichi payment".into());
                }
                accepted[a] = true;
            }
            "kita" | "nukidora" => {
                if players != 3 {
                    return Err("Unexpected north extraction".into());
                }
                nuki += 1;
                hand[30] = hand[30].saturating_sub(1);
            }
            "chi" | "pon" | "daiminkan" | "ankan" => {
                let consumed = ev.consumed.as_ref().ok_or("Missing meld tiles")?;
                let count = match kind {
                    "ankan" => 4,
                    "daiminkan" => 3,
                    _ => 2,
                };
                if consumed.len() != count || melds[a] >= 4 {
                    return Err("Invalid meld size".into());
                }
                melds[a] += 1;
                let mut ks = Vec::with_capacity(4);
                if kind != "ankan" {
                    if ev.target.is_none() || ev.target == Some(a) {
                        return Err("Invalid call target".into());
                    }
                    ks.push(tile(pai()?, players)?);
                }
                for t in consumed {
                    let k = tile(t, players)?;
                    hand[k] = hand[k].saturating_sub(1);
                    ks.push(k);
                }
                if kind == "chi" {
                    ks.sort_unstable();
                    if players != 4
                        || ks[0] >= 27
                        || ks[0] % 9 > 6
                        || ks[1] != ks[0] + 1
                        || ks[2] != ks[0] + 2
                    {
                        return Err("Invalid chi".into());
                    }
                } else if ks.iter().any(|&k| k != ks[0]) {
                    return Err("Inconsistent meld".into());
                } else if kind == "pon" {
                    pons[a][ks[0]] = true;
                } else {
                    kans += 1;
                }
            }
            "kakan" => {
                let k = tile(pai()?, players)?;
                if !pons[a][k] {
                    return Err("Missing pon for added kan".into());
                }
                pons[a][k] = false;
                hand[k] = hand[k].saturating_sub(1);
                kans += 1;
            }
            _ => (),
        }
        if kans > 4
            || nuki > 4
            || draws > 80
            || discards > 96
            || hand.iter().sum::<u8>() + melds[a] * 3 > 14
        {
            return Err("MJAI round limits exceeded".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds_depend_on_variant_and_allow_hidden_tiles() {
        let events: Vec<MjaiEvent> =
            serde_json::from_str(r#"[{"type":"start_kyoku","tehais":[["?","0p"],[],[]]}]"#)
                .unwrap();
        assert!(validate(&events, &[2], 3).is_ok());
        assert!(validate(&events, &[3], 3).is_err());
        assert!(validate(&events, &[3], 4).is_ok());
        assert!(validate(&events, &[0, 0], 4).is_err());
        let mut hand = [0; 34];
        for _ in 0..4 {
            add(&mut hand, "E", 4).unwrap();
        }
        assert!(add(&mut hand, "E", 4).is_err());
    }
    #[test]
    fn discard_index_fits_the_variant_vocabulary() {
        for (players, limit) in [(3, 67), (4, 86)] {
            let mut events: Vec<MjaiEvent> =
                serde_json::from_str(r#"[{"type":"start_kyoku"}]"#).unwrap();
            let discard: MjaiEvent =
                serde_json::from_str(r#"{"type":"dahai","actor":1,"pai":"1s"}"#).unwrap();
            events.resize(limit + 1, discard.clone());
            assert!(validate(&events, &[0], players).is_ok());
            events.push(discard);
            assert!(validate(&events, &[0], players).is_err());
        }
    }
    #[test]
    fn terminal_hands_do_not_recount_initial_tiles() {
        let events: Vec<MjaiEvent> = serde_json::from_str(
            r#"[
            {"type":"start_kyoku","tehais":[["E","E","E"],[],[]]},
            {"type":"ryukyoku","tehais":[["E","E","E"],[],[]]}
        ]"#,
        )
        .unwrap();
        assert!(validate(&events, &[0], 3).is_ok());
    }
    #[test]
    fn chi_requires_two_matching_consumed_tiles() {
        let mut ev:Vec<MjaiEvent>=serde_json::from_str(r#"[{"type":"start_kyoku"},{"type":"chi","actor":1,"target":0,"pai":"4s","consumed":["5sr","6s"]}]"#).unwrap();
        assert!(validate(&ev, &[1], 4).is_ok());
        ev[1].consumed.as_mut().unwrap().pop();
        assert!(validate(&ev, &[1], 4).is_err());
    }
}
