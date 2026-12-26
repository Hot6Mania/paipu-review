#pragma once

#include "mikiri/core/json_lite.hpp"
#include "mikiri/core/model.hpp"
#include "mikiri/core/runtime.hpp"
#include "mikiri/riichi/table_state.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <initializer_list>
#include <limits>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <vector>

namespace paipu::mikiri_native::bounds {

using mikiri::JsonValue;

inline void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message);
}

inline size_t product(std::initializer_list<int32_t> dims) {
    size_t n = 1;
    for (const int32_t d : dims) {
        require(d > 0 && n <= static_cast<size_t>(PTRDIFF_MAX) / static_cast<size_t>(d),
                "mikiri: invalid buffer dimensions");
        n *= static_cast<size_t>(d);
    }
    return n;
}

// json_lite parses recursively. Limit nesting and structural work before calling it,
// including for the second JSON document stored inside __metadata__.mikiri.
inline JsonValue parse_bounded(std::string_view s, size_t limit) {
    require(!s.empty() && s.size() <= limit, "mikiri: invalid JSON size");
    bool quoted = false, escape = false;
    int depth = 0;
    size_t tokens = 0;
    for (char c : s) {
        if (quoted) {
            if (escape) escape = false;
            else if (c == '\\') escape = true;
            else if (c == '"') quoted = false;
        } else if (c == '"') quoted = true;
        else if (c == '{' || c == '[') {
            require(++depth <= 32, "mikiri: JSON depth limit");
            ++tokens;
        } else if (c == '}' || c == ']') {
            require(--depth >= 0, "mikiri: malformed JSON");
        } else if (c == ',') ++tokens;
    }
    require(depth == 0 && !quoted && tokens <= 100000, "mikiri: invalid JSON structure");
    return mikiri::parse_json(s);
}

inline int32_t integer(const JsonValue& v, int32_t min, int32_t max) {
    const double n = v.as_double();
    require(n >= min && n <= max && std::floor(n) == n, "mikiri: integer out of range");
    return static_cast<int32_t>(n);
}

inline void check_numbers(const JsonValue& v, double limit) {
    if (v.is_number()) require(std::abs(v.as_double()) <= limit, "mikiri: numeric limit");
    for (const auto& child : v.arr_val) check_numbers(child, limit);
    for (const auto& pair : v.obj_val) check_numbers(pair.second, limit);
}

inline void check_manifest(const JsonValue& manifest) {
    check_numbers(manifest, 2147483647.0);
    const auto& a = manifest.at("actor");
    const int32_t layers = integer(a.at("layers"), 1, 32);
    const int32_t window = integer(a.at("window"), 2, 512);
    const int32_t keys = integer(a.at("keys"), 1, 39);
    const int32_t kv = integer(a.at("temporal_kv_heads"), 1, 32);
    const int32_t td = integer(a.at("temporal_head_dim"), 1, 256);
    integer(a.at("width"), 1, 2048);
    integer(a.at("ffn_width"), 1, 8192);
    require(integer(a.at("temporal_heads"), 1, 32) * td <= 2048 &&
            integer(a.at("spatial_heads"), 1, 32) * integer(a.at("spatial_head_dim"), 1, 256) <= 2048,
            "mikiri: unsupported attention geometry");
    const auto bytes = manifest.at("matrix_dtype").as_string() == "bf16" ? 2 : 4;
    require(product({layers, 2, keys, kv, window - 1, td, bytes}) <= 128 * 1024 * 1024,
            "mikiri: history limit exceeded");
    const auto& riichi = manifest.at("riichi");
    const bool sanma = integer(riichi.at("players"), 3, 4) == 3;
    const auto& tiles = riichi.at("tile_types").as_array();
    require(tiles.size() == (sanma ? 27u : 34u), "mikiri: invalid tile map");
    for (size_t i = 0; i < tiles.size(); ++i) {
        const auto expected = static_cast<int32_t>(sanma && i > 0 ? i + 7 : i);
        integer(tiles[i], expected, expected);
    }
    if (manifest.has("outcome") && !manifest.at("outcome").is_null()) {
        const auto& o = manifest.at("outcome");
        integer(o.at("width"), 1, 2048);
        integer(o.at("ffn_width"), 1, 8192);
        integer(o.at("ending_classes"), 1, 128);
        integer(o.at("value_bins"), 2, 1024);
        integer(o.at("tile_danger_classes"), 1, 64);
    }
}

// Load and validate the very same bytes passed to the upstream loader. In
// particular, check against the payload limit before narrowing on ARMv7.
inline std::vector<uint8_t> read_model(const std::string& path) {
    std::ifstream in(std::filesystem::u8path(path), std::ios::binary | std::ios::ate);
    const std::streamoff length = in.tellg();
    require(in && length > 8 && length <= 256 * 1024 * 1024, "mikiri: invalid model size");
    in.seekg(0);
    std::vector<uint8_t> bytes(static_cast<size_t>(length));
    in.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(length));
    require(in && in.peek() == std::char_traits<char>::eof(), "mikiri: incomplete or changing model");
    uint64_t header_len = 0;
    for (int i = 0; i < 8; ++i) header_len |= uint64_t(bytes[i]) << (8 * i);
    require(header_len > 0 && header_len <= 4 * 1024 * 1024 && header_len < bytes.size() - 8,
            "mikiri: invalid header length");
    const auto h = static_cast<size_t>(header_len);
    const auto payload = static_cast<int32_t>(bytes.size() - h - 8);
    const auto header = parse_bounded({reinterpret_cast<const char*>(bytes.data() + 8), h}, 4 * 1024 * 1024);
    require(header.as_object().size() <= 4097, "mikiri: too many tensors");
    check_manifest(parse_bounded(header.at("__metadata__").at("mikiri").as_string(), 256 * 1024));
    std::vector<std::pair<int32_t, int32_t>> spans;
    for (const auto& pair : header.as_object()) {
        if (pair.first == "__metadata__") continue;
        const auto& t = pair.second;
        const auto& dims = t.at("shape").as_array();
        const auto& offsets = t.at("data_offsets").as_array();
        require(dims.size() <= 8 && offsets.size() == 2, "mikiri: invalid tensor layout");
        const auto begin = integer(offsets[0], 0, payload);
        const auto end = integer(offsets[1], begin, payload);
        const auto& dtype = t.at("dtype").as_string();
        require(dtype == "F32" || dtype == "BF16", "mikiri: unsupported tensor type");
        const int32_t width = dtype == "F32" ? 4 : 2;
        int32_t size = width;
        for (const auto& dim : dims) size *= integer(dim, 1, payload / size);
        require(end - begin == size && (8 + h + begin) % width == 0, "mikiri: tensor range mismatch");
        spans.emplace_back(begin, end);
    }
    std::sort(spans.begin(), spans.end());
    int32_t previous = 0;
    for (const auto& span : spans) {
        require(span.first >= previous, "mikiri: overlapping tensors");
        previous = span.second;
    }
    return bytes;
}

inline void check_hand(const JsonValue& hand) {
    require(hand.as_array().size() <= 14, "mikiri: too many tiles");
    for (const auto& tile : hand.as_array())
        require(tile.as_string().size() <= 4, "mikiri: invalid tile");
}

inline JsonValue parse_round(std::string_view json, int32_t players, int32_t seat,
                             const std::string& bot, int32_t top_k) {
    require((players == 3 || players == 4) && seat >= 0 && seat < players &&
            (bot == "A" || bot == "B" || bot == "C" || bot == "H") && top_k >= 1 && top_k <= 64,
            "mikiri: invalid evaluation parameters");
    auto events = parse_bounded(json, 4 * 1024 * 1024);
    const auto& rows = events.as_array();
    require(!rows.empty() && rows.size() <= 1200, "mikiri: invalid event count");
    bool started = false;
    size_t draws = 0, discards = 0, dora = 0;
    for (const auto& ev : rows) {
        const auto& type = ev.at("type").as_string();
        require(!type.empty() && type.size() <= 64, "mikiri: invalid event type");
        for (auto key : {"actor", "target", "oya"}) {
            if (ev.has(key) && !ev.at(key).is_null()) integer(ev.at(key), 0, players - 1);
        }
        for (auto key : {"scores", "deltas"}) {
            if (!ev.has(key) || ev.at(key).is_null()) continue;
            const auto& scores = ev.at(key).as_array();
            require(scores.size() <= 4, "mikiri: invalid score count");
            for (const auto& value : scores) integer(value, -10000000, 10000000);
        }
        if (type == "start_kyoku") {
            require(!started, "mikiri: expected one round");
            started = true;
            integer(ev.at("kyoku"), 1, players);
            integer(ev.at("honba"), 0, 255);
            integer(ev.at("kyotaku"), 0, 255);
        } else {
            require(started || type == "start_game", "mikiri: expected start_kyoku");
        }
        if (type == "start_kyoku" || (ev.has("tehais") && !ev.at("tehais").is_null())) {
            const auto& hands = ev.at("tehais").as_array();
            require(hands.size() <= 4, "mikiri: too many hands");
            for (const auto& hand : hands) {
                if (type != "start_kyoku" && hand.is_null()) continue;
                check_hand(hand);
            }
        }
        if (ev.has("tehai") && !ev.at("tehai").is_null()) check_hand(ev.at("tehai"));
        if (type == "tsumo") ++draws;
        if (type == "dahai") ++discards;
        if (type == "dora") ++dora;
        if (ev.has("consumed") && !ev.at("consumed").is_null())
            require(ev.at("consumed").as_array().size() <= 4, "mikiri: too many meld tiles");
        for (auto key : {"pai", "dora_marker"}) {
            if (ev.has(key) && !ev.at(key).is_null())
                require(ev.at(key).as_string().size() <= 4, "mikiri: invalid tile");
        }
    }
    require(started && draws <= 80 && discards <= 96 && dora <= 4, "mikiri: invalid round length");
    return events;
}

inline void check_forward(const mikiri::MikiriModel& model, const mikiri::ForwardResult& f,
                          int32_t frames, int32_t actions, bool outcome) {
    const auto n = product({frames, actions});
    require(f.batch == 1 && f.frames == frames && f.actions == actions &&
            f.probabilities.size() == n && f.logits.size() == n && f.has_outcome == outcome,
            "mikiri: unexpected forward layout");
    if (!outcome) return;
    const auto& o = model.outcome();
    require(f.ending_classes == o.ending_classes && f.physical_tiles == model.riichi().physical_tiles &&
            f.opponents == o.opponents && f.tile_danger_classes == o.tile_danger_classes &&
            f.outcome_temperature.size() == static_cast<size_t>(frames) &&
            f.outcome_value_probs.size() == product({frames, o.value_bins}) &&
            f.outcome_tile_danger.size() == product({frames, f.physical_tiles, f.opponents, f.tile_danger_classes}) &&
            f.outcome_action_probs.size() == product({frames, actions, f.ending_classes}),
            "mikiri: unexpected outcome layout");
}

}  // namespace paipu::mikiri_native::bounds
