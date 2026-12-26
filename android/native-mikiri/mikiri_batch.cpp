#include "mikiri_batch.hpp"
#include "mikiri_validation.hpp"

#include "mikiri/core/json_lite.hpp"
#include "mikiri/core/runtime.hpp"
#include "mikiri/riichi/mjai_session.hpp"
#include "mikiri/riichi/table_state.hpp"

#include <algorithm>
#include <cstring>
#include <sstream>
#include <stdexcept>
#include <vector>

namespace paipu::mikiri_native {
namespace {

using mikiri::ForwardResult;
using mikiri::JsonValue;
using mikiri::MikiriModel;
using mikiri::MikiriRunner;
using mikiri::RingHistory;
using mikiri::Workspace;
using mikiri::riichi::ActionCandidate;
using mikiri::riichi::MjaiProjector;
using mikiri::riichi::ProjectionConfig;
using mikiri::riichi::RiichiTableState;
using mikiri::riichi::SessionStepResult;
using mikiri::riichi::format_mjai_tile;
using mikiri::riichi::row_to_tile_type;
using mikiri::riichi::tile_type_red_id;

std::string norm_tile_str(const std::string& s) {
    if (s == "0m") return "5mr";
    if (s == "0p") return "5pr";
    if (s == "0s") return "5sr";
    return s;
}

JsonValue make_str_val(std::string s) {
    JsonValue v;
    v.kind = JsonValue::Kind::String;
    v.str_val = std::move(s);
    return v;
}

JsonValue make_private_event_copy(const JsonValue& ev, int32_t seat, int32_t players) {
    if (!ev.is_object() || !ev.has("type") || !ev.at("type").is_string()) {
        return ev;
    }
    const std::string& et = ev.at("type").str_val;
    if (et == "start_kyoku") {
        JsonValue out = ev;
        if (out.has("dora_marker") && out.at("dora_marker").is_string()) {
            out.obj_val["dora_marker"].str_val = norm_tile_str(out.obj_val["dora_marker"].str_val);
        }
        if (out.has("scores") && out.at("scores").is_array()) {
            auto& sc = out.obj_val["scores"].arr_val;
            if (static_cast<int32_t>(sc.size()) > players) sc.resize(static_cast<size_t>(players));
        }
        JsonValue tehais;
        tehais.kind = JsonValue::Kind::Array;
        tehais.arr_val.resize(static_cast<size_t>(players));
        const bool has_tehais = ev.has("tehais") && ev.at("tehais").is_array();
        for (int32_t s = 0; s < players; ++s) {
            JsonValue row;
            row.kind = JsonValue::Kind::Array;
            if (s == seat && has_tehais && static_cast<size_t>(s) < ev.at("tehais").arr_val.size() &&
                ev.at("tehais").arr_val[static_cast<size_t>(s)].is_array()) {
                for (const auto& t : ev.at("tehais").arr_val[static_cast<size_t>(s)].arr_val) {
                    if (t.is_string()) row.arr_val.push_back(make_str_val(norm_tile_str(t.str_val)));
                    else row.arr_val.push_back(t);
                }
            } else {
                row.arr_val.assign(13, make_str_val("?"));
            }
            tehais.arr_val[static_cast<size_t>(s)] = std::move(row);
        }
        out.obj_val["tehais"] = std::move(tehais);
        return out;
    }
    if (et == "tsumo") {
        JsonValue out = ev;
        const int32_t actor = (out.has("actor") && out.at("actor").is_number()) ? out.at("actor").as_i32() : 0;
        if (actor == seat) {
            if (out.has("pai") && out.at("pai").is_string()) {
                out.obj_val["pai"].str_val = norm_tile_str(out.obj_val["pai"].str_val);
            }
        } else {
            out.obj_val["pai"] = make_str_val("?");
        }
        return out;
    }
    if (et == "nukidora" || et == "kita") {
        JsonValue out;
        out.kind = JsonValue::Kind::Object;
        out.obj_val["type"] = make_str_val("kita");
        if (ev.has("actor")) {
            out.obj_val["actor"] = ev.at("actor");
        } else {
            JsonValue z;
            z.kind = JsonValue::Kind::Number;
            z.num_val = 0.0;
            out.obj_val["actor"] = z;
        }
        out.obj_val["pai"] = make_str_val("N");
        return out;
    }
    return ev;
}

// Mirrors MjaiSession::action_to_label 1:1.
std::string action_to_label(int32_t action_id, const RiichiTableState& st) {
    const bool is_3p = st.is_3p();
    const int32_t F = st.tile_families();
    const int32_t gbase = st.tile_keys() * F;
    if (action_id >= gbase) {
        constexpr const char* GLOBALS[4] = {"pass", "kyuushu", "dummy", "noop"};
        const int32_t idx = action_id - gbase;
        return (idx >= 0 && idx < 4) ? GLOBALS[idx] : "unknown";
    }
    const int32_t row = action_id / F;
    const int32_t fam = action_id % F;
    const int32_t tt = row_to_tile_type(row, is_3p);
    const std::string t_ord = format_mjai_tile(tt);
    const int32_t rid = tile_type_red_id(tt);
    const std::string t_red = (rid >= 0) ? format_mjai_tile(rid) : t_ord;
    switch (fam) {
        case 0: return "dahai " + t_ord + " (tedashi)";
        case 1: return "dahai " + t_red + " (tedashi)";
        case 2: return "dahai " + t_ord + " (tsumogiri)";
        case 3: return "dahai " + t_red + " (tsumogiri)";
        case 4: return "reach+dahai " + t_ord + " (tedashi)";
        case 5: return "reach+dahai " + t_red + " (tedashi)";
        case 6: return "reach+dahai " + t_ord + " (tsumogiri)";
        case 7: return "reach+dahai " + t_red + " (tsumogiri)";
        case 8: return "kan " + t_ord;
        case 9: return "tsumo " + t_ord;
        case 10: return "ron " + t_ord;
        case 11: return "pon " + t_ord;
        case 12: return "pon " + t_ord + " (red)";
        case 13: return "daiminkan " + t_ord;
        case 14: return is_3p ? "kita N" : ("chi_low " + t_ord);
        case 15: return "chi_mid " + t_ord;
        case 16: return "chi_high " + t_ord;
        case 17: return "chi_low " + t_ord + " (red)";
        case 18: return "chi_mid " + t_ord + " (red)";
        case 19: return "chi_high " + t_ord + " (red)";
        default: return "unknown";
    }
}

struct PrecomputedAction {
    int32_t action_id;
    std::string label;
    std::string mjai_json;
    std::string reply_mjai_json;
};

struct PendingActedFrame {
    int32_t ev_idx;
    int32_t frame_idx;
    std::vector<PrecomputedAction> legal_actions;
};

// Subclass of MjaiProjector to access protected `state_` and `action_to_mjai_json`
// without modifying any upstream Mikiri source file.
class BatchProjector final : public MjaiProjector {
public:
    BatchProjector(int32_t players, const ProjectionConfig& cfg)
        : MjaiProjector(players, cfg) {}

    bool apply_safe(const JsonValue& ev, bool& reset) {
        const RiichiTableState saved_state = state_;
        try {
            return apply(ev, reset);
        } catch (...) {
            state_ = saved_state;
            clear_distance_cache();
            reset = false;
            throw;
        }
    }

    std::vector<PrecomputedAction> snapshot_legal_actions(const uint8_t* mask) const {
        const int32_t A = state_.actions();
        std::vector<PrecomputedAction> out;
        out.reserve(16);
        for (int32_t aid = 0; aid < A; ++aid) {
            if (!mask[aid]) continue;
            PrecomputedAction act;
            act.action_id = aid;
            act.label = action_to_label(aid, state_);
            act.mjai_json = action_to_mjai_json(aid, state_, false);
            act.reply_mjai_json = action_to_mjai_json(aid, state_, true);
            out.push_back(std::move(act));
        }
        return out;
    }
};

SessionStepResult build_step_result_for_frame(
    const MikiriModel& model,
    const ForwardResult& fwd,
    int32_t actions_dim,
    int32_t frame_idx,
    int32_t top_k,
    const std::vector<PrecomputedAction>& legal_actions
) {
    SessionStepResult res;
    res.frames_consumed = 1;
    // check_forward has verified the full vector lengths for this batch.
    bounds::require(frame_idx >= 0 && frame_idx < fwd.frames && actions_dim == fwd.actions,
                    "mikiri: invalid frame index");
    const size_t frame_off = static_cast<size_t>(frame_idx) * static_cast<size_t>(actions_dim);
    for (const auto& action : legal_actions) {
        const auto id = action.action_id;
        bounds::require(id >= 0 && id < actions_dim &&
                        std::isfinite(fwd.probabilities[frame_off + static_cast<size_t>(id)]) &&
                        std::isfinite(fwd.logits[frame_off + static_cast<size_t>(id)]),
                        "mikiri: invalid action score");
    }

    if (fwd.has_outcome) {
        res.has_outcome = true;
        const size_t bins = static_cast<size_t>(model.outcome().value_bins);
        const size_t v_off = static_cast<size_t>(frame_idx) * bins;
        res.value_probs.assign(
            fwd.outcome_value_probs.begin() + static_cast<ptrdiff_t>(v_off),
            fwd.outcome_value_probs.begin() + static_cast<ptrdiff_t>(v_off + bins)
        );
        res.temperature = fwd.outcome_temperature[static_cast<size_t>(frame_idx)];
        res.physical_tiles = fwd.physical_tiles;
        res.opponents = fwd.opponents;
        res.tile_danger_classes = fwd.tile_danger_classes;
        const size_t td_stride =
            static_cast<size_t>(fwd.physical_tiles) * static_cast<size_t>(fwd.opponents) *
            static_cast<size_t>(fwd.tile_danger_classes);
        const size_t td_off = static_cast<size_t>(frame_idx) * td_stride;
        res.tile_danger.assign(
            fwd.outcome_tile_danger.begin() + static_cast<ptrdiff_t>(td_off),
            fwd.outcome_tile_danger.begin() + static_cast<ptrdiff_t>(td_off + td_stride)
        );
    }

    if (legal_actions.empty()) {
        res.acted = false;
        return res;
    }

    std::vector<size_t> order(legal_actions.size());
    for (size_t i = 0; i < order.size(); ++i) order[i] = i;
    std::sort(order.begin(), order.end(), [&](size_t ia, size_t ib) {
        const int32_t a = legal_actions[ia].action_id;
        const int32_t b = legal_actions[ib].action_id;
        return fwd.probabilities[frame_off + static_cast<size_t>(a)] >
               fwd.probabilities[frame_off + static_cast<size_t>(b)];
    });

    const auto& best = legal_actions[order.front()];
    res.acted = true;
    res.chosen_action = best.action_id;
    res.reply_mjai_json = best.reply_mjai_json;

    const size_t k_lim = std::min<size_t>(order.size(), static_cast<size_t>(std::max(1, top_k)));
    res.top_k.reserve(k_lim);
    for (size_t i = 0; i < k_lim; ++i) {
        const auto& meta = legal_actions[order[i]];
        const int32_t aid = meta.action_id;
        ActionCandidate cand;
        cand.action_id = aid;
        cand.probability = fwd.probabilities[frame_off + static_cast<size_t>(aid)];
        cand.logit = fwd.logits[frame_off + static_cast<size_t>(aid)];
        cand.label = meta.label;
        cand.mjai_json = meta.mjai_json;
        if (fwd.has_outcome) {
            const size_t c_e = static_cast<size_t>(fwd.ending_classes);
            const size_t base = (frame_off + static_cast<size_t>(aid)) * c_e;
            cand.outcome_probs.assign(
                fwd.outcome_action_probs.begin() + static_cast<ptrdiff_t>(base),
                fwd.outcome_action_probs.begin() + static_cast<ptrdiff_t>(base + c_e)
            );
        }
        res.top_k.push_back(std::move(cand));
    }
    return res;
}

}  // namespace

std::unique_ptr<ModelHandle> load_model_file(const std::string& path) {
    auto handle = std::make_unique<ModelHandle>();
    handle->model = MikiriModel::load_bytes(bounds::read_model(path));
    return handle;
}

std::string eval_round_batch_json(
    const ModelHandle& handle,
    int32_t seat,
    bool east_only,
    const std::string& bot,
    int32_t top_k,
    bool with_outcome,
    bool mask_private,
    std::string_view events_json
) {
    if (!handle.model) {
        throw std::runtime_error("mikiri_native: null model handle");
    }
    const auto& model = *handle.model;
    const int32_t players = model.riichi().players;
    const auto parsed = bounds::parse_round(events_json, players, seat, bot, top_k);
    const auto& raw_events = parsed.as_array("events");

    ProjectionConfig pcfg{seat, east_only, bot};
    BatchProjector projector(players, pcfg);
    MikiriRunner runner(handle.model);
    RingHistory ring = runner.new_ring();
    Workspace ws;
    ForwardResult fwd;

    const int32_t K = projector.state().keys();
    const int32_t S = projector.state().slots();
    const int32_t A = projector.state().actions();
    bounds::require(K == model.actor().keys && S == model.actor().slots && A == model.actor().actions,
                    "mikiri: projector/model mismatch");
    const size_t cell_size = bounds::product({K, S});
    const int32_t NOOP_ID = A - 1;
    const bool run_outcome = with_outcome && model.has_outcome();

    std::vector<int16_t> chunk_cells;
    std::vector<uint8_t> chunk_masks;
    int32_t chunk_frames = 0;
    std::vector<PendingActedFrame> pending_steps;

    std::ostringstream out;
    out << "[";
    bool first_out = true;

    auto flush_chunk = [&]() {
        if (chunk_frames <= 0) return;
        if (!pending_steps.empty()) {
            runner.advance(ring, chunk_cells.data(), chunk_masks.data(), chunk_frames, run_outcome, ws, fwd);
            bounds::check_forward(model, fwd, chunk_frames, A, run_outcome);
            for (const auto& step : pending_steps) {
                const auto res = build_step_result_for_frame(
                    model, fwd, A, step.frame_idx, top_k, step.legal_actions);
                if (!res.acted || res.top_k.empty()) continue;
                if (!first_out) out << ",";
                first_out = false;
                out << "{\"ev_idx\":" << step.ev_idx << ",\"step\":" << res.to_json() << "}";
            }
        } else {
            // No acted frames in this chunk (e.g., before a reset); still advance if more chunks follow.
            runner.advance(ring, chunk_cells.data(), chunk_masks.data(), chunk_frames, false, ws, fwd);
        }
        chunk_cells.clear();
        chunk_masks.clear();
        chunk_frames = 0;
        pending_steps.clear();
    };

    for (size_t ei = 0; ei < raw_events.size(); ++ei) {
        const JsonValue& raw_ev = raw_events[ei];
        JsonValue priv_storage;
        const JsonValue* ev_ptr = &raw_ev;
        if (mask_private) {
            priv_storage = make_private_event_copy(raw_ev, seat, players);
            ev_ptr = &priv_storage;
        }
        const JsonValue& ev = *ev_ptr;

        if (ev.is_object() && ev.has("type") && ev.at("type").is_string()) {
            const std::string& et = ev.at("type").str_val;
            if ((et == "start_game" || et == "start_kyoku") && chunk_frames > 0) {
                flush_chunk();
                ring.reset();
            }
        }

        bool reset = false;
        // Never continue a round after a rejected state update.
        const bool emitted = projector.apply_safe(ev, reset);
        if (reset && chunk_frames == 0) {
            ring.reset();
        }
        if (!emitted) continue;

        // Keep the runner's temporal history while bounding peak workspace.
        if (chunk_frames == 64) flush_chunk();
        const size_t c_off = chunk_cells.size();
        const size_t m_off = chunk_masks.size();
        chunk_cells.resize(c_off + cell_size);
        chunk_masks.resize(m_off + static_cast<size_t>(A));
        projector.project_current(chunk_cells.data() + c_off, chunk_masks.data() + m_off);

        const int32_t f_idx = chunk_frames++;
        const uint8_t* mask_ptr = chunk_masks.data() + m_off;
        if (!mask_ptr[NOOP_ID]) {
            auto legal = projector.snapshot_legal_actions(mask_ptr);
            if (!legal.empty()) {
                PendingActedFrame pf;
                pf.ev_idx = static_cast<int32_t>(ei);
                pf.frame_idx = f_idx;
                pf.legal_actions = std::move(legal);
                pending_steps.push_back(std::move(pf));
            }
        }
    }

    if (chunk_frames > 0 && !pending_steps.empty()) {
        flush_chunk();
    }

    out << "]";
    return out.str();
}

std::string eval_whatif_json(
    const ModelHandle& handle,
    int32_t seat,
    bool east_only,
    const std::string& bot,
    int32_t top_k,
    bool mask_private,
    std::string_view events_json
) {
    if (!handle.model) {
        throw std::runtime_error("mikiri_native: null model handle");
    }
    const auto& model = *handle.model;
    const int32_t players = model.riichi().players;
    const auto parsed = bounds::parse_round(events_json, players, seat, bot, top_k);
    const auto& raw_events = parsed.as_array("events");

    ProjectionConfig pcfg{seat, east_only, bot};
    BatchProjector projector(players, pcfg);
    MikiriRunner runner(handle.model);
    RingHistory ring = runner.new_ring();
    Workspace ws;
    ForwardResult fwd;

    const int32_t K = projector.state().keys();
    const int32_t S = projector.state().slots();
    const int32_t A = projector.state().actions();
    bounds::require(K == model.actor().keys && S == model.actor().slots && A == model.actor().actions,
                    "mikiri: projector/model mismatch");
    const size_t cell_size = bounds::product({K, S});
    const int32_t NOOP_ID = A - 1;
    const bool run_outcome = model.has_outcome();

    std::vector<int16_t> prefix_cells;
    std::vector<uint8_t> prefix_masks;
    int32_t prefix_frames = 0;

    std::vector<int16_t> last_cell(cell_size);
    std::vector<uint8_t> last_mask(static_cast<size_t>(A));
    std::vector<PrecomputedAction> last_legal;
    bool last_emitted = false;

    for (size_t ei = 0; ei < raw_events.size(); ++ei) {
        const bool is_last = (ei + 1 == raw_events.size());
        const JsonValue& raw_ev = raw_events[ei];
        JsonValue priv_storage;
        const JsonValue* ev_ptr = &raw_ev;
        if (mask_private) {
            priv_storage = make_private_event_copy(raw_ev, seat, players);
            ev_ptr = &priv_storage;
        }
        const JsonValue& ev = *ev_ptr;

        bool reset = false;
        const bool emitted = projector.apply_safe(ev, reset);
        if (reset) {
            prefix_cells.clear();
            prefix_masks.clear();
            prefix_frames = 0;
            ring.reset();
        }
        if (!emitted) continue;

        if (!is_last) {
            if (prefix_frames == 64) {
                runner.advance(ring, prefix_cells.data(), prefix_masks.data(), prefix_frames, false, ws, fwd);
                prefix_cells.clear();
                prefix_masks.clear();
                prefix_frames = 0;
            }
            const size_t c_off = prefix_cells.size();
            const size_t m_off = prefix_masks.size();
            prefix_cells.resize(c_off + cell_size);
            prefix_masks.resize(m_off + static_cast<size_t>(A));
            projector.project_current(prefix_cells.data() + c_off, prefix_masks.data() + m_off);
            ++prefix_frames;
        } else {
            projector.project_current(last_cell.data(), last_mask.data());
            last_emitted = true;
            if (!last_mask[NOOP_ID]) {
                last_legal = projector.snapshot_legal_actions(last_mask.data());
            }
        }
    }

    if (!last_emitted) {
        return SessionStepResult{}.to_json();
    }

    if (prefix_frames > 0) {
        runner.advance(ring, prefix_cells.data(), prefix_masks.data(), prefix_frames, false, ws, fwd);
    }
    runner.advance(ring, last_cell.data(), last_mask.data(), 1, run_outcome, ws, fwd);
    bounds::check_forward(model, fwd, 1, A, run_outcome);
    auto res = build_step_result_for_frame(model, fwd, A, 0, top_k, last_legal);
    return res.to_json();
}

}  // namespace paipu::mikiri_native
