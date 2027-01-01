//! Epsilon-Prism browser WebAssembly inference engine (4P v2 & 3P v3).

pub mod input;
pub mod mahjong;
pub mod model;
pub mod v4;
pub mod weights;

#[path = "../../mjai_bounds.rs"]
mod mjai_bounds;

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use serde::{Deserialize, Serialize};

use crate::input::{build_single_row_inputs, DecisionKind, RoundState};
use crate::mahjong::{parse_tile, tile_str, ActionType, LegalAction, MjaiEvent, TileSelection};
use crate::model::{forward_single_row, FormatLayout};
use crate::v4::forward_v4_single_row;
use crate::weights::{load_any_prism_weights, PrismModelWeights};

pub const DISPLAY_TEMPERATURE: f64 = 0.002;

pub struct PrismEngine {
    pub weights: PrismModelWeights,
    pub layout: FormatLayout,
}

impl PrismEngine {
    pub fn load(model_json: &str, weights_bytes: &[u8]) -> Result<Self, String> {
        let weights = load_any_prism_weights(model_json, weights_bytes)?;
        let layout = if weights.is_v4() {
            FormatLayout::for_v4_4p()
        } else {
            FormatLayout::for_variant(weights.is_3p())
        };
        Ok(Self { weights, layout })
    }

    pub fn eval_decision(
        &self,
        st: &RoundState,
        seat: usize,
        dkind: DecisionKind,
        legal: &[LegalAction],
    ) -> EvaluatedSpot {
        let inp = build_single_row_inputs(st, &self.layout, seat, dkind, legal);
        let out = match &self.weights {
            PrismModelWeights::Composed(w) => forward_single_row(w, &self.layout, &inp),
            PrismModelWeights::V4(w) => forward_v4_single_row(w, &self.layout, &inp),
        };

        let mut best_score = f32::NEG_INFINITY;
        for &s in &out.action_scores {
            if s > best_score {
                best_score = s;
            }
        }
        let losses: Vec<f64> = out
            .action_scores
            .iter()
            .map(|&s| ((best_score - s).max(0.0)) as f64)
            .collect();
        let exps: Vec<f64> = losses
            .iter()
            .map(|&l| (-l / DISPLAY_TEMPERATURE).exp())
            .collect();
        let sum_e: f64 = exps.iter().sum();
        let probs: Vec<f64> = exps
            .iter()
            .map(|&e| if sum_e > 0.0 { e / sum_e } else { 0.0 })
            .collect();

        let mut order: Vec<usize> = (0..legal.len()).collect();
        order.sort_by(|&a, &b| {
            losses[a]
                .partial_cmp(&losses[b])
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| {
                    probs[b]
                        .partial_cmp(&probs[a])
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
        });

        let called_tile = if st.last_event_tile >= 0 {
            Some(st.last_event_tile as usize)
        } else {
            None
        };
        let is_reaction = matches!(
            dkind,
            DecisionKind::Response | DecisionKind::Chankan | DecisionKind::NukiResponse
        );

        let mut candidates = Vec::with_capacity(order.len());
        for &idx in &order {
            let act = legal[idx];
            let act_str = act.to_action_str(called_tile, self.weights.is_3p());
            let loss = (losses[idx] * 100_000.0).round() / 100_000.0;
            let prob = (probs[idx] * 10_000.0).round() / 10_000.0;
            let tsumogiri = match act.atype {
                ActionType::Dahai | ActionType::RiichiDahai => Some(act.selection.tsumogiri()),
                _ => None,
            };
            let (deal_in, danger_points) = match act.atype {
                ActionType::Dahai | ActionType::RiichiDahai => {
                    read_tile_danger(&out.deal_in, &out.danger_points, act.tile)
                }
                _ => (None, None),
            };
            candidates.push(CandidateOut {
                action: act_str,
                ev: -loss,
                loss,
                prob,
                tsumogiri,
                deal_in,
                danger_points,
                legal_index: idx,
                category: act.category().to_string(),
            });
        }

        let tenpai: Vec<f64> = out
            .tenpai
            .iter()
            .map(|&v| ((v.clamp(0.0, 1.0) as f64) * 10_000.0).round() / 10_000.0)
            .collect();

        let mut hand_deal_in = HashMap::new();
        let mut hand_danger_points = HashMap::new();
        if !is_reaction {
            for k in 0..34 {
                if st.hands[seat][k] == 0 {
                    continue;
                }
                let (di, dp) = read_tile_danger(&out.deal_in, &out.danger_points, k);
                let has_red = (st.hand_red[seat] & crate::mahjong::red_suit_bit(k)) != 0;
                let non_red = st.hands[seat][k] - u8::from(has_red);
                if non_red > 0 {
                    let ts = tile_str(k, false);
                    if let Some(v) = di {
                        hand_deal_in.insert(ts.clone(), v);
                    }
                    if let Some(v) = dp {
                        hand_danger_points.insert(ts, v);
                    }
                }
                if has_red {
                    let ts = tile_str(k, true);
                    if let Some(v) = di {
                        hand_deal_in.insert(ts.clone(), v);
                    }
                    if let Some(v) = dp {
                        hand_danger_points.insert(ts, v);
                    }
                }
            }
        }

        EvaluatedSpot {
            candidates,
            tenpai,
            hand_deal_in,
            hand_danger_points,
        }
    }
}

fn read_tile_danger(
    deal_in: &[f32; 34],
    danger_points: &[f32; 34],
    kind: usize,
) -> (Option<f64>, Option<i32>) {
    if kind >= 34 {
        return (None, None);
    }
    let di_raw = deal_in[kind];
    let di = if di_raw.is_finite() {
        Some(((di_raw.clamp(0.0, 1.0) as f64) * 10_000.0).round() / 10_000.0)
    } else {
        None
    };
    let dp_raw = danger_points[kind];
    let dp = if dp_raw.is_finite() && di.map(|v| v >= 0.005).unwrap_or(true) {
        let pts = ((dp_raw as f64) / 100.0).round() as i32 * 100;
        if (1000..=48000).contains(&pts) {
            Some(pts)
        } else {
            None
        }
    } else {
        None
    };
    (di, dp)
}

#[derive(Debug, Clone, Serialize)]
pub struct CandidateOut {
    pub action: String,
    pub ev: f64,
    pub loss: f64,
    pub prob: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tsumogiri: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deal_in: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub danger_points: Option<i32>,
    #[serde(skip_serializing)]
    pub legal_index: usize,
    #[serde(skip_serializing)]
    pub category: String,
}

pub struct EvaluatedSpot {
    pub candidates: Vec<CandidateOut>,
    pub tenpai: Vec<f64>,
    pub hand_deal_in: HashMap<String, f64>,
    pub hand_danger_points: HashMap<String, i32>,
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
    pub actual_rank: usize,
    pub facing_riichi: bool,
    pub is_oya: bool,
    pub is_all_last: bool,
    pub led_to_deal_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual_tsumogiri: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub best_tsumogiri: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_event_idx: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_pai: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger_actor: Option<usize>,
    pub tenpai: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deal_in: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub danger_points: Option<i32>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub hand_deal_in: HashMap<String, f64>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub hand_danger_points: HashMap<String, i32>,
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
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub hand_danger_points: HashMap<String, i32>,
}

fn hand_tiles_sorted(st: &RoundState, seat: usize) -> Vec<String> {
    let mut out = Vec::new();
    for k in 0..34 {
        let cnt = st.hands[seat][k];
        if cnt == 0 {
            continue;
        }
        let has_red = (st.hand_red[seat] & crate::mahjong::red_suit_bit(k)) != 0;
        if has_red {
            out.push(tile_str(k, true));
        }
        for _ in 0..(cnt - u8::from(has_red)) {
            out.push(tile_str(k, false));
        }
    }
    out
}

fn build_context(st: &RoundState, seat: usize) -> DecisionContextOut {
    let drawn = if st.drawn_tile[seat] >= 0 {
        Some(tile_str(st.drawn_tile[seat] as usize, st.drawn_red[seat]))
    } else {
        None
    };
    let melds = st.melds[seat]
        .iter()
        .map(|m| {
            serde_json::json!({
                "type": match m.mtype {
                    crate::mahjong::MeldType::Chi => "chi",
                    crate::mahjong::MeldType::Pon => "pon",
                    crate::mahjong::MeldType::Daiminkan => "daiminkan",
                    crate::mahjong::MeldType::Ankan => "ankan",
                    crate::mahjong::MeldType::Kakan => "kakan",
                },
                "tiles": m.tiles().into_iter().map(|t| tile_str(t, false)).collect::<Vec<_>>(),
            })
        })
        .collect();
    let dora = st.indicators.iter().map(|&k| tile_str(k, false)).collect();
    let scores = st.scores[..st.seats].to_vec();
    let riichi_seats = (0..st.seats).filter(|&s| st.riichi[s] > 0).collect();
    DecisionContextOut {
        hand: hand_tiles_sorted(st, seat),
        drawn,
        melds,
        dora,
        scores,
        riichi_seats,
        remaining: st.live_wall,
    }
}

fn match_actual_action(
    events: &[MjaiEvent],
    at_idx: usize,
    seat: usize,
    is_reaction: bool,
    legal: &[LegalAction],
    called_tile: Option<usize>,
    is_3p: bool,
) -> Option<(usize, usize, bool)> {
    // Returns (legal_index, answer_event_idx, led_to_deal_in)
    let mut matched_legal: Option<usize> = None;
    let mut answer_idx = at_idx;

    for i in (at_idx + 1)..events.len() {
        let ev = &events[i];
        match ev.etype.as_str() {
            "dora" | "reach_accepted" => continue,
            "end_kyoku" | "ryukyoku" => {
                if ev.etype == "ryukyoku" && ev.reason.as_deref() == Some("kyushukyuhai") && !is_reaction {
                    matched_legal = legal.iter().position(|a| a.atype == ActionType::KyushuKyuhai);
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
                        if let Some((k, r)) = nxt.pai.as_deref().and_then(parse_tile) {
                            let ts = nxt.tsumogiri.unwrap_or(false);
                            let want_sel = TileSelection::discard(r, ts);
                            matched_legal = legal
                                .iter()
                                .position(|a| {
                                    a.atype == ActionType::RiichiDahai
                                        && a.tile == k
                                        && a.selection == want_sel
                                })
                                .or_else(|| {
                                    legal.iter().position(|a| {
                                        a.atype == ActionType::RiichiDahai
                                            && a.tile == k
                                            && a.selection.red() == r
                                    })
                                })
                                .or_else(|| {
                                    legal
                                        .iter()
                                        .position(|a| a.atype == ActionType::RiichiDahai && a.tile == k)
                                });
                            answer_idx = i + 1;
                            break;
                        }
                    }
                }
                continue;
            }
            match ev.etype.as_str() {
                "dahai" => {
                    if let Some((k, r)) = ev.pai.as_deref().and_then(parse_tile) {
                        let ts = ev.tsumogiri.unwrap_or(false);
                        let want_sel = TileSelection::discard(r, ts);
                        matched_legal = legal
                            .iter()
                            .position(|a| {
                                a.atype == ActionType::Dahai && a.tile == k && a.selection == want_sel
                            })
                            .or_else(|| {
                                legal.iter().position(|a| {
                                    a.atype == ActionType::Dahai
                                        && a.tile == k
                                        && a.selection.red() == r
                                })
                            })
                            .or_else(|| {
                                legal
                                    .iter()
                                    .position(|a| a.atype == ActionType::Dahai && a.tile == k)
                            });
                        answer_idx = i;
                    }
                }
                "ankan" => {
                    let k = ev
                        .consumed
                        .as_ref()
                        .and_then(|v| v.first())
                        .and_then(|s| parse_tile(s))
                        .map(|(k, _)| k);
                    if let Some(k) = k {
                        matched_legal = legal
                            .iter()
                            .position(|a| a.atype == ActionType::Ankan && a.tile == k);
                        answer_idx = i;
                    }
                }
                "kakan" => {
                    if let Some((k, _)) = ev.pai.as_deref().and_then(parse_tile) {
                        matched_legal = legal
                            .iter()
                            .position(|a| a.atype == ActionType::Kakan && a.tile == k);
                        answer_idx = i;
                    }
                }
                "kita" | "nukidora" => {
                    matched_legal = legal.iter().position(|a| a.atype == ActionType::Nuki);
                    answer_idx = i;
                }
                "hora" => {
                    matched_legal = legal.iter().position(|a| a.atype == ActionType::TsumoAgari);
                    answer_idx = i;
                }
                _ => {}
            }
            break;
        } else {
            // Reaction window
            if ev.etype == "hora" && ev.actor == Some(seat) {
                matched_legal = legal.iter().position(|a| a.atype == ActionType::RonAgari);
                answer_idx = i;
                break;
            }
            if matches!(ev.etype.as_str(), "chi" | "pon" | "daiminkan") && ev.actor == Some(seat) {
                let want_t = match ev.etype.as_str() {
                    "chi" => ActionType::Chi,
                    "pon" => ActionType::Pon,
                    _ => ActionType::Daiminkan,
                };
                let cons: Vec<(usize, bool)> = ev
                    .consumed
                    .as_ref()
                    .map(|v| v.iter().filter_map(|s| parse_tile(s)).collect())
                    .unwrap_or_default();
                let hand_red = cons.iter().any(|&(_, r)| r);
                let mut all_k: Vec<usize> = cons.iter().map(|&(k, _)| k).collect();
                if let Some(ct) = called_tile {
                    all_k.push(ct);
                }
                let base = all_k.into_iter().min().unwrap_or(0);
                matched_legal = legal
                    .iter()
                    .position(|a| {
                        a.atype == want_t
                            && (want_t != ActionType::Chi || a.base == base)
                            && (want_t == ActionType::Daiminkan || a.selection.red() == hand_red)
                    })
                    .or_else(|| {
                        legal
                            .iter()
                            .position(|a| a.atype == want_t && (want_t != ActionType::Chi || a.base == base))
                    });
                answer_idx = i;
                break;
            }
            if matches!(ev.etype.as_str(), "tsumo" | "chi" | "pon" | "daiminkan") {
                matched_legal = legal.iter().position(|a| a.atype == ActionType::Pass);
                answer_idx = at_idx;
                break;
            }
        }
    }

    let _ = is_3p;
    let l_idx = matched_legal?;
    let mut led_to_deal_in = false;
    if matches!(
        legal[l_idx].atype,
        ActionType::Dahai | ActionType::RiichiDahai
    ) {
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
    Some((l_idx, answer_idx, led_to_deal_in))
}

pub fn evaluate_round(engine: &PrismEngine, req: &RoundEvalRequest) -> Result<Vec<DecisionOut>, String> {
    mjai_bounds::validate(&req.events, &req.seats, engine.layout.seats)?;
    let is_3p = engine.weights.is_3p();
    let seats_n = if is_3p { 3 } else { 4 };
    let mut st = RoundState::from_start_kyoku(&req.events[0], is_3p, req.east_only);
    let mut turns = [0usize; 4];
    let all_last_no = if req.east_only {
        seats_n - 1
    } else {
        4 + seats_n - 1
    };
    let is_all_last = req.round_no >= all_last_no;
    let mut decisions = Vec::new();

    for i in 1..req.events.len() {
        let ev = &req.events[i];
        st.apply_event(ev);

        match ev.etype.as_str() {
            "tsumo" => {
                let actor = ev.actor.unwrap_or(0);
                if actor < seats_n {
                    turns[actor] += 1;
                    if req.seats.contains(&actor) {
                        let legal = st.enumerate_turn_actions(actor, false);
                        if legal.len() >= 2 {
                            if let Some((actual_lidx, ans_idx, deal_in_flag)) =
                                match_actual_action(&req.events, i, actor, false, &legal, None, is_3p)
                            {
                                let spot = engine.eval_decision(&st, actor, DecisionKind::Turn, &legal);
                                if let Some(dec) = build_decision_out(
                                    &st,
                                    actor,
                                    ans_idx,
                                    turns[actor].max(1),
                                    is_all_last,
                                    deal_in_flag,
                                    false,
                                    None,
                                    actual_lidx,
                                    spot,
                                ) {
                                    decisions.push(dec);
                                }
                            }
                        }
                    }
                }
            }
            "chi" | "pon" => {
                let actor = ev.actor.unwrap_or(0);
                if actor < seats_n && req.seats.contains(&actor) {
                    let legal = st.enumerate_turn_actions(actor, true);
                    if legal.len() >= 2 {
                        if let Some((actual_lidx, ans_idx, deal_in_flag)) =
                            match_actual_action(&req.events, i, actor, false, &legal, None, is_3p)
                        {
                            let spot = engine.eval_decision(
                                &st,
                                actor,
                                DecisionKind::PostCallDahai,
                                &legal,
                            );
                            if let Some(dec) = build_decision_out(
                                &st,
                                actor,
                                ans_idx,
                                turns[actor].max(1),
                                is_all_last,
                                deal_in_flag,
                                false,
                                None,
                                actual_lidx,
                                spot,
                            ) {
                                decisions.push(dec);
                            }
                        }
                    }
                }
            }
            "dahai" | "kakan" | "kita" | "nukidora" => {
                let from = ev.actor.unwrap_or(0);
                let (tile, is_red) = if ev.etype == "kita" || ev.etype == "nukidora" {
                    (crate::mahjong::PEI, false)
                } else {
                    match ev.pai.as_deref().and_then(parse_tile) {
                        Some(x) => x,
                        None => continue,
                    }
                };
                let dkind = match ev.etype.as_str() {
                    "kakan" => DecisionKind::Chankan,
                    "kita" | "nukidora" => DecisionKind::NukiResponse,
                    _ => DecisionKind::Response,
                };
                for &s in &req.seats {
                    if s >= seats_n || s == from {
                        continue;
                    }
                    let legal = st.enumerate_response_actions(s, from, tile, is_red, dkind);
                    if legal.len() >= 2 {
                        if let Some((actual_lidx, ans_idx, _)) = match_actual_action(
                            &req.events,
                            i,
                            s,
                            true,
                            &legal,
                            Some(tile),
                            is_3p,
                        ) {
                            let spot = engine.eval_decision(&st, s, dkind, &legal);
                            if let Some(dec) = build_decision_out(
                                &st,
                                s,
                                ans_idx,
                                turns[s].max(1),
                                is_all_last,
                                false,
                                true,
                                Some((i, tile_str(tile, is_red), from)),
                                actual_lidx,
                                spot,
                            ) {
                                decisions.push(dec);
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

#[allow(clippy::too_many_arguments)]
fn build_decision_out(
    st: &RoundState,
    seat: usize,
    step_idx: usize,
    turn: usize,
    is_all_last: bool,
    led_to_deal_in: bool,
    _is_reaction: bool,
    trigger: Option<(usize, String, usize)>,
    actual_lidx: usize,
    spot: EvaluatedSpot,
) -> Option<DecisionOut> {
    if spot.candidates.is_empty() {
        return None;
    }
    let chosen_pos = spot
        .candidates
        .iter()
        .position(|c| c.legal_index == actual_lidx)?;
    let best_c = &spot.candidates[0];
    let actual_c = &spot.candidates[chosen_pos];
    let facing_riichi = (0..st.seats).any(|s| s != seat && st.riichi[s] > 0);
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
        actual_rank: chosen_pos + 1,
        facing_riichi,
        is_oya: seat == st.dealer,
        is_all_last,
        led_to_deal_in,
        actual_tsumogiri: actual_c.tsumogiri,
        best_tsumogiri: best_c.tsumogiri,
        trigger_event_idx: trig_idx,
        trigger_pai: trig_pai,
        trigger_actor: trig_actor,
        tenpai: spot.tenpai,
        deal_in: actual_c.deal_in,
        danger_points: actual_c.danger_points,
        hand_deal_in: spot.hand_deal_in,
        hand_danger_points: spot.hand_danger_points,
        candidates: spot.candidates.into_iter().take(6).collect(),
        context: build_context(st, seat),
    })
}

pub fn evaluate_whatif(
    engine: &PrismEngine,
    req: &WhatIfEvalRequest,
) -> Result<WhatIfEvalResponse, String> {
    mjai_bounds::validate(&req.prefix, &[req.seat], engine.layout.seats)?;
    let is_3p = engine.weights.is_3p();
    let mut st = RoundState::from_start_kyoku(&req.prefix[0], is_3p, req.east_only);
    for ev in &req.prefix[1..] {
        st.apply_event(ev);
    }
    let last = req.prefix.last().unwrap();
    let (dkind, legal) = match last.etype.as_str() {
        "tsumo" if last.actor == Some(req.seat) => {
            (DecisionKind::Turn, st.enumerate_turn_actions(req.seat, false))
        }
        "chi" | "pon" if last.actor == Some(req.seat) => (
            DecisionKind::PostCallDahai,
            st.enumerate_turn_actions(req.seat, true),
        ),
        "dahai" | "kakan" | "kita" | "nukidora" if last.actor != Some(req.seat) => {
            let from = last.actor.unwrap_or(0);
            let (tile, is_red) = if last.etype == "kita" || last.etype == "nukidora" {
                (crate::mahjong::PEI, false)
            } else {
                last.pai
                    .as_deref()
                    .and_then(parse_tile)
                    .ok_or_else(|| "Invalid trigger tile".to_string())?
            };
            let dk = match last.etype.as_str() {
                "kakan" => DecisionKind::Chankan,
                "kita" | "nukidora" => DecisionKind::NukiResponse,
                _ => DecisionKind::Response,
            };
            (dk, st.enumerate_response_actions(req.seat, from, tile, is_red, dk))
        }
        _ => (DecisionKind::Turn, st.enumerate_turn_actions(req.seat, false)),
    };
    if legal.is_empty() {
        return Err("편집된 국면에서 선택 가능한 합법 타패/행동이 없습니다.".into());
    }
    let spot = engine.eval_decision(&st, req.seat, dkind, &legal);
    Ok(WhatIfEvalResponse {
        candidates: spot.candidates.into_iter().take(8).collect(),
        tenpai: spot.tenpai,
        hand_deal_in: spot.hand_deal_in,
        hand_danger_points: spot.hand_danger_points,
    })
}

// =========================================================================
// Minimal C-ABI WASM exports (zero wasm-bindgen version coupling)
// =========================================================================

thread_local! {
    static LAST_ERR: RefCell<CString> = RefCell::new(CString::new("").unwrap());
    static LAST_OUT: RefCell<CString> = RefCell::new(CString::new("").unwrap());
}

fn set_err(msg: &str) {
    LAST_ERR.with(|c| {
        *c.borrow_mut() = CString::new(msg.replace('\0', " ")).unwrap();
    });
}

fn set_out(s: &str) -> *const c_char {
    LAST_OUT.with(|c| {
        *c.borrow_mut() = CString::new(s.replace('\0', " ")).unwrap();
        c.borrow().as_ptr()
    })
}

#[no_mangle]
pub extern "C" fn prism_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::new();
    if len == 0 || len > 256 * 1024 * 1024 || v.try_reserve_exact(len).is_err() {
        set_err("Invalid WASM allocation size");
        return std::ptr::null_mut();
    }
    let ptr = v.as_mut_ptr();
    std::mem::forget(v);
    ptr
}

#[no_mangle]
pub unsafe extern "C" fn prism_dealloc(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        let _ = Vec::from_raw_parts(ptr, 0, len);
    }
}

#[no_mangle]
pub extern "C" fn prism_last_error() -> *const c_char {
    LAST_ERR.with(|c| c.borrow().as_ptr())
}

#[no_mangle]
pub unsafe extern "C" fn prism_load_model(
    model_json_ptr: *const u8,
    model_json_len: usize,
    weights_ptr: *const u8,
    weights_len: usize,
) -> *mut PrismEngine {
    if model_json_ptr.is_null() || weights_ptr.is_null()
        || !(1..=4 * 1024 * 1024).contains(&model_json_len)
        || !(1..=256 * 1024 * 1024).contains(&weights_len) {
        set_err("Invalid Prism buffers");
        return std::ptr::null_mut();
    }
    let json_slice = std::slice::from_raw_parts(model_json_ptr, model_json_len);
    let weights_slice = std::slice::from_raw_parts(weights_ptr, weights_len);
    let json_str = match std::str::from_utf8(json_slice) {
        Ok(s) => s,
        Err(e) => {
            set_err(&format!("Invalid UTF-8 model.json: {e}"));
            return std::ptr::null_mut();
        }
    };
    match PrismEngine::load(json_str, weights_slice) {
        Ok(engine) => Box::into_raw(Box::new(engine)),
        Err(e) => {
            set_err(&e);
            std::ptr::null_mut()
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn prism_free_model(engine: *mut PrismEngine) {
    if !engine.is_null() {
        let _ = Box::from_raw(engine);
    }
}

#[no_mangle]
pub unsafe extern "C" fn prism_eval_round(
    engine: *const PrismEngine,
    req_json_ptr: *const c_char,
) -> *const c_char {
    if engine.is_null() || req_json_ptr.is_null() {
        set_err("Null argument to prism_eval_round");
        return std::ptr::null();
    }
    let req_str = match CStr::from_ptr(req_json_ptr).to_str() {
        Ok(s) => s,
        Err(e) => {
            set_err(&format!("Invalid UTF-8 request: {e}"));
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
            set_err(&format!("Invalid RoundEvalRequest JSON: {e}"));
            return std::ptr::null();
        }
    };
    match evaluate_round(&*engine, &req) {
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
pub unsafe extern "C" fn prism_eval_whatif(
    engine: *const PrismEngine,
    req_json_ptr: *const c_char,
) -> *const c_char {
    if engine.is_null() || req_json_ptr.is_null() {
        set_err("Null argument to prism_eval_whatif");
        return std::ptr::null();
    }
    let req_str = match CStr::from_ptr(req_json_ptr).to_str() {
        Ok(s) => s,
        Err(e) => {
            set_err(&format!("Invalid UTF-8 request: {e}"));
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
            set_err(&format!("Invalid WhatIfEvalRequest JSON: {e}"));
            return std::ptr::null();
        }
    };
    match evaluate_whatif(&*engine, &req) {
        Ok(res) => match serde_json::to_string(&res) {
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
    fn test_real_prism_4p_and_3p_models() {
        if let Ok(dir) = std::env::var("PRISM_4P_MODEL_DIR") {
            let p4_json = format!("{dir}/model.json");
            let p4_w = format!("{dir}/weights.bin");
            assert!(std::path::Path::new(&p4_w).is_file());
            let eng = PrismEngine::load(
                &std::fs::read_to_string(&p4_json).unwrap(),
                &std::fs::read(&p4_w).unwrap(),
            )
            .expect("load 4p prism");
            let events: Vec<MjaiEvent> = serde_json::from_str(
                r#"[
                {"type":"start_kyoku","bakaze":"E","kyoku":1,"honba":0,"kyotaku":0,"oya":0,"scores":[25000,25000,25000,25000],"dora_marker":"1p","tehais":[["1m","2m","3m","4p","5p","6p","7s","8s","9s","E","E","P","C"],["1m","1m","1m","1m","2m","2m","2m","2m","3m","3m","3m","3m","4m"],["4m","4m","4m","5m","5m","5m","5mr","6m","6m","6m","6m","7m","7m"],["7m","7m","8m","8m","8m","8m","9m","9m","9m","9m","1p","1p","1p"]]},
                {"type":"tsumo","actor":0,"pai":"5s"},
                {"type":"dahai","actor":0,"pai":"P","tsumogiri":false}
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
            let decs = evaluate_round(&eng, &req).unwrap();
            let dt = t0.elapsed().as_millis();
            assert_eq!(decs.len(), 1);
            println!(
                "4P Prism v760 ({dt}ms): best={} top3={:?} tenpai={:?}",
                decs[0].best,
                decs[0]
                    .candidates
                    .iter()
                    .take(3)
                    .map(|c| format!("{}:p={:.3},loss={:.5}", c.action, c.prob, c.loss))
                    .collect::<Vec<_>>(),
                decs[0].tenpai
            );
            // Best discard from 123m 456p 789s EE P C + 5s should be P or C (isolated honor)!
            assert!(
                decs[0].best == "P" || decs[0].best == "C",
                "unexpected 4P best discard: {}",
                decs[0].best
            );
        }

        if let Ok(dir) = std::env::var("PRISM_3P_MODEL_DIR") {
            let p3_json = format!("{dir}/model.json");
            let p3_w = format!("{dir}/weights.bin");
            assert!(std::path::Path::new(&p3_w).is_file());
            let eng = PrismEngine::load(
                &std::fs::read_to_string(&p3_json).unwrap(),
                &std::fs::read(&p3_w).unwrap(),
            )
            .expect("load 3p prism");
            let events: Vec<MjaiEvent> = serde_json::from_str(
                r#"[
                {"type":"start_kyoku","bakaze":"E","kyoku":1,"honba":0,"kyotaku":0,"oya":0,"scores":[35000,35000,35000],"dora_marker":"1p","tehais":[["1m","9m","1p","2p","3p","4p","5p","6p","7s","8s","9s","E","E"],["1m","1m","1m","9m","9m","9m","1p","1p","1p","2p","2p","2p","3p"],["3p","3p","4p","4p","4p","5p","5p","5pr","6p","6p","6p","7p","7p"]]},
                {"type":"tsumo","actor":0,"pai":"5s"},
                {"type":"dahai","actor":0,"pai":"9m","tsumogiri":false}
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
            let decs = evaluate_round(&eng, &req).unwrap();
            let dt = t0.elapsed().as_millis();
            assert_eq!(decs.len(), 1);
            println!(
                "3P Prism v413 ({dt}ms): best={} top3={:?} tenpai={:?}",
                decs[0].best,
                decs[0]
                    .candidates
                    .iter()
                    .take(3)
                    .map(|c| format!("{}:p={:.3},loss={:.5}", c.action, c.prob, c.loss))
                    .collect::<Vec<_>>(),
                decs[0].tenpai
            );
            assert!(
                decs[0].best == "1m" || decs[0].best == "9m",
                "unexpected 3P best discard: {}",
                decs[0].best
            );
        }

        if let (Ok(dir), Ok(jsonl_path)) = (
            std::env::var("PRISM_4P_MODEL_DIR"),
            std::env::var("PRISM_V4_PARITY_JSONL"),
        ) {
            let eng = PrismEngine::load(
                &std::fs::read_to_string(format!("{dir}/model.json")).unwrap(),
                &std::fs::read(format!("{dir}/weights.bin")).unwrap(),
            )
            .expect("load v4 prism");
            let events: Vec<MjaiEvent> = std::fs::read_to_string(&jsonl_path)
                .unwrap()
                .lines()
                .filter(|l| {
                    let t = l.trim();
                    !t.is_empty() && !t.contains("\"start_game\"") && !t.contains("\"end_game\"")
                })
                .map(|l| serde_json::from_str::<MjaiEvent>(l).unwrap())
                .collect();
            let req = RoundEvalRequest {
                events,
                seats: vec![0, 1, 2, 3],
                east_only: false,
                round_no: 0,
            };
            let decs = evaluate_round(&eng, &req).unwrap();
            for (i, d) in decs.iter().enumerate() {
                let top4: Vec<String> = d
                    .candidates
                    .iter()
                    .take(4)
                    .map(|c| {
                        format!(
                            "{}:v={:.6},p={:.4},loss={:.5}",
                            c.action, c.ev, c.prob, c.loss
                        )
                    })
                    .collect();
                println!(
                    "RUST DEC#{} seat={} n={} cat={} best={} ({})",
                    i,
                    d.seat,
                    d.candidates.len(),
                    d.category,
                    d.best,
                    top4.join(", ")
                );
            }
        }
    }
}
