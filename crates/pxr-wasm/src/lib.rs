//! PxR (`ShintaroMinami/pxr-mahjong`) browser WebAssembly inference engine (4P).

pub mod mjai_driver;
pub mod nn;
pub mod pt_loader;
pub mod pxr;
pub mod rv;
pub mod sp;

#[path = "../../mjai_bounds.rs"]
mod mjai_bounds;

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use serde::{Deserialize, Serialize};

use crate::mjai_driver::{MjaiEvent, PxrTable, parse_tile, slot_str, tile_str};
use crate::nn::{N_ACTIONS, PxrWeights};
use crate::pt_loader::load_pt_state_dict;
use crate::pxr::play::actions::red_of;
use crate::pxr::rules::tiles::slot_kind;
use crate::rv::action::{Action, ActionType};

pub struct PxrEngine {
    pub weights: PxrWeights,
}

impl PxrEngine {
    pub fn load_pt(pt_bytes: &[u8]) -> Result<Self, String> {
        let sd = load_pt_state_dict(pt_bytes)?;
        let weights = PxrWeights::from_state_dict(&sd)?;
        Ok(Self { weights })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CandidateOut {
    pub action: String,
    pub ev: f64,
    pub loss: f64,
    pub prob: f64,
    pub logit: f64,
    pub logit_gap: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tsumogiri: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deal_in: Option<f64>,
    #[serde(skip_serializing)]
    pub action_idx: usize,
    #[serde(skip_serializing)]
    pub category: String,
}

#[derive(Debug, Deserialize)]
pub struct RoundEvalRequest {
    pub events: Vec<MjaiEvent>,
    pub seats: Vec<usize>,
    pub east_only: bool,
    pub round_no: usize,
}

#[derive(Debug, Serialize)]
pub struct DecisionContextOut {
    pub hand: Vec<String>,
    pub drawn: Option<String>,
    pub melds: Vec<serde_json::Value>,
    pub dora: Vec<String>,
    pub scores: Vec<i32>,
    pub riichi_seats: Vec<usize>,
    pub remaining: usize,
}

#[derive(Debug, Serialize)]
pub struct DecisionOut {
    pub step_idx: usize,
    pub turn: usize,
    pub seat: usize,
    pub category: String,
    pub actual: String,
    pub best: String,
    pub best_ev: f64,
    pub actual_ev: f64,
    pub ev_loss: f64,
    pub prob: f64,
    pub best_prob: f64,
    pub logit_gap: f64,
    pub actual_rank: usize,
    pub facing_riichi: bool,
    pub is_oya: bool,
    pub is_all_last: bool,
    pub led_to_deal_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_event_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_pai: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_actor: Option<usize>,
    pub tenpai: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deal_in: Option<f64>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub hand_deal_in: HashMap<String, f64>,
    pub candidates: Vec<CandidateOut>,
    pub context: DecisionContextOut,
}

#[derive(Debug, Deserialize)]
pub struct WhatIfEvalRequest {
    pub prefix: Vec<MjaiEvent>,
    pub seat: usize,
    pub east_only: bool,
}

#[derive(Debug, Serialize)]
pub struct WhatIfEvalResponse {
    pub candidates: Vec<CandidateOut>,
    pub tenpai: Vec<f64>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub hand_deal_in: HashMap<String, f64>,
}

/// Convert PxR action index `0..121` into the unified holo-tracker / prism action string + category.
fn format_pxr_action(
    idx: usize,
    legal: &[Action],
    called_tile: Option<(usize, bool)>,
) -> (String, &'static str, Option<usize>) {
    match idx {
        0..=36 => (slot_str(idx), "discard", Some(slot_kind(idx))),
        37..=73 => {
            let s = idx - 37;
            (format!("riichi:{}", slot_str(s)), "riichi", Some(slot_kind(s)))
        }
        74..=107 => {
            let k = idx - 74;
            if let Some(a) = legal.iter().find(|a| {
                matches!(a.action_type, ActionType::Kakan)
                    && a.tile.is_some_and(|t| usize::from(t / 4) == k)
            }) {
                let red = a.tile.is_some_and(|t| red_of(t).is_some());
                (format!("kakan:{}", tile_str(k, red)), "call", None)
            } else {
                (format!("ankan:{}", tile_str(k, false)), "call", None)
            }
        }
        108 => ("tsumo".to_string(), "agari", None),
        109 => ("kyushu".to_string(), "other", None),
        110 => ("skip".to_string(), "call", None),
        111 => ("ron".to_string(), "agari", None),
        112 => {
            let k = called_tile.map(|(k, _)| k).unwrap_or(0);
            (format!("kan:{}", tile_str(k, false)), "call", None)
        }
        113..=118 => {
            let ct = called_tile.map(|(k, _)| k).unwrap_or(0);
            let sub = idx - 113;
            let pos = sub / 2; // 0: called is lowest, 1: middle, 2: highest
            let red = (sub % 2) == 1;
            let base = ct.saturating_sub(pos);
            let mut parts = Vec::with_capacity(2);
            for k in base..base + 3 {
                if k == ct {
                    continue;
                }
                let is_r = red && matches!(k, 4 | 13 | 22);
                parts.push(tile_str(k, is_r));
            }
            (format!("chi:{}", parts.join("")), "call", None)
        }
        119..=120 => {
            let k = called_tile.map(|(k, _)| k).unwrap_or(0);
            let red = idx == 120;
            let t0 = tile_str(k, red);
            let t1 = tile_str(k, false);
            (format!("pon:{t0}{t1}"), "call", None)
        }
        _ => ("skip".to_string(), "other", None),
    }
}

fn hand_tiles_sorted(tbl: &PxrTable, seat: usize) -> Vec<String> {
    let mut ids = tbl.hands[seat].clone();
    ids.sort_unstable();
    ids.into_iter()
        .map(|t| tile_str(usize::from(t / 4), red_of(t).is_some()))
        .collect()
}

fn build_context(tbl: &PxrTable, seat: usize) -> DecisionContextOut {
    let drawn = tbl
        .drawn
        .map(|d| tile_str(usize::from(d / 4), red_of(d).is_some()));
    let melds = tbl.melds[seat]
        .iter()
        .map(|m| {
            serde_json::json!({
                "type": match m.meld_type {
                    crate::rv::types::MeldType::Chi => "chi",
                    crate::rv::types::MeldType::Pon => "pon",
                    crate::rv::types::MeldType::Daiminkan => "daiminkan",
                    crate::rv::types::MeldType::Ankan => "ankan",
                    crate::rv::types::MeldType::Kakan => "kakan",
                },
                "tiles": m.tiles.iter().map(|&t| tile_str(usize::from(t / 4), red_of(t).is_some())).collect::<Vec<_>>(),
            })
        })
        .collect();
    let dora = tbl
        .doras
        .iter()
        .map(|&t| tile_str(usize::from(t / 4), red_of(t).is_some()))
        .collect();
    let scores = tbl.scores.to_vec();
    let riichi_seats = (0..4).filter(|&s| tbl.riichi[s]).collect();
    DecisionContextOut {
        hand: hand_tiles_sorted(tbl, seat),
        drawn,
        melds,
        dora,
        scores,
        riichi_seats,
        remaining: usize::from(tbl.live),
    }
}

struct EvaluatedSpot {
    candidates: Vec<CandidateOut>,
    tenpai: Vec<f64>,
    hand_deal_in: HashMap<String, f64>,
}

fn build_evaluated_spot(
    tbl: &PxrTable,
    seat: usize,
    is_reaction: bool,
    legal: &[Action],
    mask: u128,
    called_tile: Option<(usize, bool)>,
    out: &crate::nn::PolicyEvalOut,
) -> EvaluatedSpot {
    let mut legal_indices = Vec::new();
    let mut best_logit = f32::NEG_INFINITY;
    for i in 0..N_ACTIONS {
        if (mask >> i) & 1 != 0 {
            legal_indices.push(i);
            if out.logits[i] > best_logit {
                best_logit = out.logits[i];
            }
        }
    }
    let mut exps = Vec::with_capacity(legal_indices.len());
    let mut sum_e = 0.0f64;
    for &i in &legal_indices {
        let e = ((out.logits[i] - best_logit) as f64).exp();
        exps.push(e);
        sum_e += e;
    }

    let mut cands = Vec::with_capacity(legal_indices.len());
    for (pos, &i) in legal_indices.iter().enumerate() {
        let prob = if sum_e > 0.0 { exps[pos] / sum_e } else { 0.0 };
        let logit = out.logits[i] as f64;
        let gap = ((best_logit as f64) - logit).max(0.0);
        let (action, cat, tile_k) = format_pxr_action(i, legal, called_tile);
        let deal_in = tile_k.map(|k| ((out.deal_in[k] as f64) * 10_000.0).round() / 10_000.0);
        cands.push(CandidateOut {
            action,
            ev: -((gap * 10_000.0).round() / 10_000.0),
            loss: (gap * 10_000.0).round() / 10_000.0,
            prob: (prob * 10_000.0).round() / 10_000.0,
            logit: (logit * 10_000.0).round() / 10_000.0,
            logit_gap: (gap * 10_000.0).round() / 10_000.0,
            tsumogiri: None,
            deal_in,
            action_idx: i,
            category: cat.to_string(),
        });
    }
    cands.sort_by(|a, b| {
        b.logit
            .partial_cmp(&a.logit)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let tenpai: Vec<f64> = out
        .opp_tenpai
        .iter()
        .map(|&v| ((v.clamp(0.0, 1.0) as f64) * 10_000.0).round() / 10_000.0)
        .collect();

    let mut hand_deal_in = HashMap::new();
    if !is_reaction {
        for &t in &tbl.hands[seat] {
            let k = usize::from(t / 4);
            let ts = tile_str(k, red_of(t).is_some());
            let v = ((out.deal_in[k] as f64) * 10_000.0).round() / 10_000.0;
            hand_deal_in.insert(ts, v);
        }
    }

    EvaluatedSpot {
        candidates: cands,
        tenpai,
        hand_deal_in,
    }
}

fn slot_of_mjai(pai: &str) -> Option<usize> {
    let (k, r) = parse_tile(pai)?;
    if r {
        match k {
            4 => Some(34),
            13 => Some(35),
            22 => Some(36),
            _ => Some(usize::from(k)),
        }
    } else {
        Some(usize::from(k))
    }
}

/// Match actual MJAI action after `at_idx` to a PxR action index `0..121`.
/// Returns `(action_idx, answer_event_idx, led_to_deal_in)`.
fn match_actual_pxr_action(
    events: &[MjaiEvent],
    at_idx: usize,
    seat: usize,
    is_reaction: bool,
    mask: u128,
    called_tile: Option<(usize, bool)>,
) -> Option<(usize, usize, bool)> {
    let mut matched: Option<usize> = None;
    let mut answer_idx = at_idx;

    for i in (at_idx + 1)..events.len() {
        let ev = &events[i];
        match ev.etype.as_str() {
            "dora" | "reach_accepted" => continue,
            "end_kyoku" | "ryukyoku" => {
                if ev.etype == "ryukyoku"
                    && ev.reason.as_deref() == Some("kyushukyuhai")
                    && !is_reaction
                    && (mask >> 109) & 1 != 0
                {
                    matched = Some(109);
                    answer_idx = i;
                }
                break;
            }
            _ => {}
        }

        if !is_reaction {
            if ev.actor != Some(seat) {
                break;
            }
            if ev.etype == "reach" {
                if let Some(nxt) = events.get(i + 1) {
                    if nxt.etype == "dahai" && nxt.actor == Some(seat) {
                        if let Some(s) = nxt.pai.as_deref().and_then(slot_of_mjai) {
                            let idx = 37 + s;
                            if (mask >> idx) & 1 != 0 {
                                matched = Some(idx);
                            } else if (mask >> (37 + slot_kind(s))) & 1 != 0 {
                                matched = Some(37 + slot_kind(s));
                            }
                            answer_idx = i + 1;
                            break;
                        }
                    }
                }
                continue;
            }
            match ev.etype.as_str() {
                "dahai" => {
                    if let Some(s) = ev.pai.as_deref().and_then(slot_of_mjai) {
                        if (mask >> s) & 1 != 0 {
                            matched = Some(s);
                        } else if (mask >> slot_kind(s)) & 1 != 0 {
                            matched = Some(slot_kind(s));
                        }
                        answer_idx = i;
                    }
                }
                "ankan" => {
                    if let Some((k, _)) = ev
                        .consumed
                        .as_ref()
                        .and_then(|v| v.first())
                        .and_then(|s| parse_tile(s))
                    {
                        let idx = 74 + usize::from(k);
                        if (mask >> idx) & 1 != 0 {
                            matched = Some(idx);
                            answer_idx = i;
                        }
                    }
                }
                "kakan" => {
                    if let Some((k, _)) = ev.pai.as_deref().and_then(parse_tile) {
                        let idx = 74 + usize::from(k);
                        if (mask >> idx) & 1 != 0 {
                            matched = Some(idx);
                            answer_idx = i;
                        }
                    }
                }
                "hora" => {
                    if (mask >> 108) & 1 != 0 {
                        matched = Some(108);
                        answer_idx = i;
                    }
                }
                _ => {}
            }
            break;
        } else {
            if ev.etype == "hora" && ev.actor == Some(seat) {
                if (mask >> 111) & 1 != 0 {
                    matched = Some(111);
                    answer_idx = i;
                }
                break;
            }
            if matches!(ev.etype.as_str(), "chi" | "pon" | "daiminkan") && ev.actor == Some(seat) {
                let cons: Vec<(u8, bool)> = ev
                    .consumed
                    .as_ref()
                    .map(|v| v.iter().filter_map(|s| parse_tile(s)).collect())
                    .unwrap_or_default();
                let red = usize::from(cons.iter().any(|&(_, r)| r));
                let idx = match ev.etype.as_str() {
                    "daiminkan" => 112,
                    "pon" => 119 + red,
                    _ => {
                        let ct = called_tile.map(|(k, _)| k as u8).unwrap_or(0);
                        let pos = cons.iter().filter(|&&(k, _)| k < ct).count();
                        113 + 2 * pos + red
                    }
                };
                if (mask >> idx) & 1 != 0 {
                    matched = Some(idx);
                    answer_idx = i;
                }
                break;
            }
            if matches!(ev.etype.as_str(), "tsumo" | "chi" | "pon" | "daiminkan") {
                if (mask >> 110) & 1 != 0 {
                    matched = Some(110);
                    answer_idx = at_idx;
                }
                break;
            }
        }
    }

    let a_idx = matched?;
    let mut led_to_deal_in = false;
    if a_idx < 74 {
        for j in (answer_idx + 1)..events.len().min(answer_idx + 5) {
            let nxt = &events[j];
            if nxt.etype == "hora" && nxt.target == Some(seat) && nxt.actor != Some(seat) {
                led_to_deal_in = true;
                break;
            }
            if matches!(nxt.etype.as_str(), "tsumo" | "chi" | "pon" | "daiminkan") {
                break;
            }
        }
    }
    Some((a_idx, answer_idx, led_to_deal_in))
}

#[allow(clippy::too_many_arguments)]
fn build_decision_out(
    tbl: &PxrTable,
    seat: usize,
    step_idx: usize,
    turn: usize,
    is_all_last: bool,
    led_to_deal_in: bool,
    trigger: Option<(usize, String, usize)>,
    actual_aidx: usize,
    spot: EvaluatedSpot,
) -> Option<DecisionOut> {
    if spot.candidates.is_empty() {
        return None;
    }
    let chosen_pos = spot
        .candidates
        .iter()
        .position(|c| c.action_idx == actual_aidx)?;
    let best_c = &spot.candidates[0];
    let actual_c = &spot.candidates[chosen_pos];
    let facing_riichi = (0..4).any(|s| s != seat && tbl.riichi[s]);
    let (trig_idx, trig_pai, trig_actor) = match trigger {
        Some((i, p, a)) => (Some(i), Some(p), Some(a)),
        None => (None, None, None),
    };
    Some(DecisionOut {
        step_idx,
        turn,
        seat,
        category: actual_c.category.clone(),
        actual: actual_c.action.clone(),
        best: best_c.action.clone(),
        best_ev: 0.0,
        actual_ev: actual_c.ev,
        ev_loss: actual_c.loss,
        prob: actual_c.prob,
        best_prob: best_c.prob,
        logit_gap: actual_c.logit_gap,
        actual_rank: chosen_pos + 1,
        facing_riichi,
        is_oya: seat == usize::from(tbl.oya),
        is_all_last,
        led_to_deal_in,
        trigger_event_idx: trig_idx,
        trigger_pai: trig_pai,
        trigger_actor: trig_actor,
        tenpai: spot.tenpai,
        deal_in: actual_c.deal_in,
        hand_deal_in: spot.hand_deal_in,
        candidates: spot.candidates.into_iter().take(6).collect(),
        context: build_context(tbl, seat),
    })
}

pub fn evaluate_round(engine: &PxrEngine, req: &RoundEvalRequest) -> Result<Vec<DecisionOut>, String> {
    mjai_bounds::validate(&req.events, &req.seats, 4)?;
    let mut tbl = PxrTable::from_start_kyoku(&engine.weights, &req.events[0], req.east_only)?;
    let mut turns = [0usize; 4];
    let all_last_no = if req.east_only { 3 } else { 7 };
    let is_all_last = req.round_no >= all_last_no;
    let mut decisions = Vec::new();

    for i in 1..req.events.len() {
        let ev = &req.events[i];
        tbl.apply_event(ev)?;

        match ev.etype.as_str() {
            "tsumo" => {
                let actor = ev.actor.unwrap_or(0);
                if actor < 4 {
                    turns[actor] += 1;
                    if req.seats.contains(&actor) {
                        let legal = tbl.legal_own_turn(actor, false);
                        if legal.len() >= 2 {
                            if let Ok((mask, eval_out)) = tbl.eval_decision(&engine.weights, actor, &legal) {
                                if mask.count_ones() >= 2 {
                                    if let Some((actual_aidx, ans_idx, deal_in_flag)) =
                                        match_actual_pxr_action(&req.events, i, actor, false, mask, None)
                                    {
                                        let spot = build_evaluated_spot(
                                            &tbl, actor, false, &legal, mask, None, &eval_out,
                                        );
                                        if let Some(dec) = build_decision_out(
                                            &tbl,
                                            actor,
                                            ans_idx,
                                            turns[actor].max(1),
                                            is_all_last,
                                            deal_in_flag,
                                            None,
                                            actual_aidx,
                                            spot,
                                        ) {
                                            decisions.push(dec);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "chi" | "pon" => {
                let actor = ev.actor.unwrap_or(0);
                if actor < 4 && req.seats.contains(&actor) {
                    let legal = tbl.legal_own_turn(actor, true);
                    if legal.len() >= 2 {
                        if let Ok((mask, eval_out)) = tbl.eval_decision(&engine.weights, actor, &legal) {
                            if mask.count_ones() >= 2 {
                                if let Some((actual_aidx, ans_idx, deal_in_flag)) =
                                    match_actual_pxr_action(&req.events, i, actor, false, mask, None)
                                {
                                    let spot = build_evaluated_spot(
                                        &tbl, actor, false, &legal, mask, None, &eval_out,
                                    );
                                    if let Some(dec) = build_decision_out(
                                        &tbl,
                                        actor,
                                        ans_idx,
                                        turns[actor].max(1),
                                        is_all_last,
                                        deal_in_flag,
                                        None,
                                        actual_aidx,
                                        spot,
                                    ) {
                                        decisions.push(dec);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "dahai" | "kakan" => {
                let from = ev.actor.unwrap_or(0);
                let Some(tile_id) = tbl.last_discard_tile else {
                    continue;
                };
                let (tk, tr) = (usize::from(tile_id / 4), red_of(tile_id).is_some());
                let chankan = ev.etype == "kakan";
                for &s in &req.seats {
                    if s >= 4 || s == from {
                        continue;
                    }
                    let legal = tbl.legal_reaction(s, from, tile_id, chankan);
                    if legal.len() >= 2 {
                        if let Ok((mask, eval_out)) = tbl.eval_decision(&engine.weights, s, &legal) {
                            if mask.count_ones() >= 2 {
                                if let Some((actual_aidx, ans_idx, _)) = match_actual_pxr_action(
                                    &req.events,
                                    i,
                                    s,
                                    true,
                                    mask,
                                    Some((tk, tr)),
                                ) {
                                    let spot = build_evaluated_spot(
                                        &tbl,
                                        s,
                                        true,
                                        &legal,
                                        mask,
                                        Some((tk, tr)),
                                        &eval_out,
                                    );
                                    if let Some(dec) = build_decision_out(
                                        &tbl,
                                        s,
                                        ans_idx,
                                        turns[s].max(1),
                                        is_all_last,
                                        false,
                                        Some((i, tile_str(tk, tr), from)),
                                        actual_aidx,
                                        spot,
                                    ) {
                                        decisions.push(dec);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    decisions.sort_by_key(|d| (d.step_idx, d.seat));
    Ok(decisions)
}

pub fn evaluate_whatif(engine: &PxrEngine, req: &WhatIfEvalRequest) -> Result<WhatIfEvalResponse, String> {
    mjai_bounds::validate(&req.prefix, &[req.seat], 4)?;
    let mut tbl = PxrTable::from_start_kyoku(&engine.weights, &req.prefix[0], req.east_only)?;
    for ev in &req.prefix[1..] {
        tbl.apply_event(ev)?;
    }
    let last = req.prefix.last().unwrap();
    let (is_reaction, legal, called) = match last.etype.as_str() {
        "tsumo" if last.actor == Some(req.seat) => (false, tbl.legal_own_turn(req.seat, false), None),
        "chi" | "pon" if last.actor == Some(req.seat) => (false, tbl.legal_own_turn(req.seat, true), None),
        "dahai" | "kakan" if last.actor != Some(req.seat) => {
            let from = last.actor.unwrap_or(0);
            let tile_id = tbl
                .last_discard_tile
                .ok_or_else(|| "Missing trigger tile".to_string())?;
            let (tk, tr) = (usize::from(tile_id / 4), red_of(tile_id).is_some());
            (
                true,
                tbl.legal_reaction(req.seat, from, tile_id, last.etype == "kakan"),
                Some((tk, tr)),
            )
        }
        _ => return Err("Unsupported What-If decision point".into()),
    };
    if legal.is_empty() {
        return Err("No legal actions at this What-If state".into());
    }
    let (mask, eval_out) = tbl.eval_decision(&engine.weights, req.seat, &legal)?;
    let spot = build_evaluated_spot(&tbl, req.seat, is_reaction, &legal, mask, called, &eval_out);
    Ok(WhatIfEvalResponse {
        candidates: spot.candidates,
        tenpai: spot.tenpai,
        hand_deal_in: spot.hand_deal_in,
    })
}

// =========================================================================
// WebAssembly C-ABI Exports (mirrors prism-wasm)
// =========================================================================

thread_local! {
    static ENGINE: RefCell<Option<PxrEngine>> = const { RefCell::new(None) };
    static LAST_ERR: RefCell<CString> = RefCell::new(CString::new("").unwrap());
    static LAST_OUT: RefCell<CString> = RefCell::new(CString::new("").unwrap());
}

fn set_err(msg: &str) {
    let clean = msg.replace('\0', " ");
    LAST_ERR.with(|e| {
        *e.borrow_mut() = CString::new(clean).unwrap_or_else(|_| CString::new("error").unwrap());
    });
}

fn set_out(s: &str) -> *const c_char {
    LAST_OUT.with(|o| {
        *o.borrow_mut() = CString::new(s).unwrap_or_else(|_| CString::new("{}").unwrap());
        o.borrow().as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn pxr_alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::new();
    if len == 0 || len > 256 * 1024 * 1024 || buf.try_reserve_exact(len).is_err() {
        set_err("Invalid WASM allocation size");
        return std::ptr::null_mut();
    }
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn pxr_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[no_mangle]
pub extern "C" fn pxr_last_error() -> *const c_char {
    LAST_ERR.with(|e| e.borrow().as_ptr())
}

#[no_mangle]
pub unsafe extern "C" fn pxr_init_pt(pt_ptr: *const u8, pt_len: usize) -> i32 {
    if pt_ptr.is_null() || !(1..=256 * 1024 * 1024).contains(&pt_len) {
        set_err("Invalid .pt buffer size");
        return -1;
    }
    let bytes = std::slice::from_raw_parts(pt_ptr, pt_len);
    match PxrEngine::load_pt(bytes) {
        Ok(eng) => {
            ENGINE.with(|e| *e.borrow_mut() = Some(eng));
            0
        }
        Err(err) => {
            set_err(&err);
            -1
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn pxr_eval_round(req_ptr: *const c_char) -> *const c_char {
    if req_ptr.is_null() {
        set_err("Null request pointer");
        return std::ptr::null();
    }
    let req_str = match CStr::from_ptr(req_ptr).to_str() {
        Ok(s) => s,
        Err(e) => {
            set_err(&format!("UTF-8 error: {e}"));
            return std::ptr::null();
        }
    };
    if req_str.len() > 4 * 1024 * 1024 {
        set_err("Round request too large");
        return std::ptr::null();
    }
    let req: RoundEvalRequest = match serde_json::from_str(req_str) {
        Ok(r) => r,
        Err(e) => {
            set_err(&format!("JSON parse error: {e}"));
            return std::ptr::null();
        }
    };
    let res = ENGINE.with(|cell| {
        let borrow = cell.borrow();
        let Some(eng) = borrow.as_ref() else {
            return Err("PxR engine not initialized".to_string());
        };
        evaluate_round(eng, &req)
    });
    match res {
        Ok(decs) => match serde_json::to_string(&decs) {
            Ok(s) => set_out(&s),
            Err(e) => {
                set_err(&format!("Serialize error: {e}"));
                std::ptr::null()
            }
        },
        Err(e) => {
            set_err(&e);
            std::ptr::null()
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn pxr_eval_whatif(req_ptr: *const c_char) -> *const c_char {
    if req_ptr.is_null() {
        set_err("Null request pointer");
        return std::ptr::null();
    }
    let req_str = match CStr::from_ptr(req_ptr).to_str() {
        Ok(s) => s,
        Err(e) => {
            set_err(&format!("UTF-8 error: {e}"));
            return std::ptr::null();
        }
    };
    if req_str.len() > 4 * 1024 * 1024 {
        set_err("What-If request too large");
        return std::ptr::null();
    }
    let req: WhatIfEvalRequest = match serde_json::from_str(req_str) {
        Ok(r) => r,
        Err(e) => {
            set_err(&format!("JSON parse error: {e}"));
            return std::ptr::null();
        }
    };
    let res = ENGINE.with(|cell| {
        let borrow = cell.borrow();
        let Some(eng) = borrow.as_ref() else {
            return Err("PxR engine not initialized".to_string());
        };
        evaluate_whatif(eng, &req)
    });
    match res {
        Ok(resp) => match serde_json::to_string(&resp) {
            Ok(s) => set_out(&s),
            Err(e) => {
                set_err(&format!("Serialize error: {e}"));
                std::ptr::null()
            }
        },
        Err(e) => {
            set_err(&e);
            std::ptr::null()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_real_pxr_7m_inference_and_speed() {
        let Ok(path) = std::env::var("PXR_MODEL_PATH") else { return; };
        let bytes = std::fs::read(path).expect("read PXR_MODEL_PATH");
        let t_load = std::time::Instant::now();
        let eng = PxrEngine::load_pt(&bytes).expect("load pxr_7M_v1.2.pt");
        let load_ms = t_load.elapsed().as_millis();

        let events: Vec<MjaiEvent> = serde_json::from_str(
            r#"[
            {"type":"start_kyoku","bakaze":"E","kyoku":1,"honba":0,"kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],"dora_marker":"1p","tehais":[["1m","2m","3m","4p","5p","6p","7s","8s","9s","E","E","P","C"],["1m","1m","1m","1m","2m","2m","2m","2m","3m","3m","3m","3m","4m"],["4m","4m","4m","5m","5m","5m","5mr","6m","6m","6m","6m","7m","7m"],["7m","7m","8m","8m","8m","8m","9m","9m","9m","9m","1p","1p","1p"]]},
            {"type":"tsumo","actor":0,"pai":"5s"},
            {"type":"dahai","actor":0,"pai":"P","tsumogiri":false},
            {"type":"tsumo","actor":1,"pai":"2p"},
            {"type":"dahai","actor":1,"pai":"2p","tsumogiri":true},
            {"type":"tsumo","actor":2,"pai":"3p"},
            {"type":"dahai","actor":2,"pai":"3p","tsumogiri":true},
            {"type":"tsumo","actor":3,"pai":"4s"},
            {"type":"dahai","actor":3,"pai":"4s","tsumogiri":true},
            {"type":"tsumo","actor":0,"pai":"6s"},
            {"type":"dahai","actor":0,"pai":"C","tsumogiri":false}
        ]"#,
        )
        .unwrap();
        let req = RoundEvalRequest {
            events,
            seats: vec![0],
            east_only: false,
            round_no: 0,
        };
        let t0 = std::time::Instant::now();
        let decs = evaluate_round(&eng, &req).expect("evaluate_round");
        let eval_ms = t0.elapsed().as_millis();
        assert_eq!(decs.len(), 2);
        println!("PxR 7M load={load_ms}ms, 2-decision eval={eval_ms}ms");
        for d in &decs {
            println!(
                "  turn={} best={} actual={} top3={:?} tenpai={:?}",
                d.turn,
                d.best,
                d.actual,
                d.candidates
                    .iter()
                    .take(3)
                    .map(|c| format!("{}:p={:.4},l={:.4}", c.action, c.prob, c.logit))
                    .collect::<Vec<_>>(),
                d.tenpai
            );
        }
        assert!(decs[0].best == "P" || decs[0].best == "C");
        assert_eq!(decs[1].best, "riichi:C");
    }
}
