// Embedded bot table matching upstream `mikiri.json` 1:1.
// Avoids `dladdr()` + adjacent filesystem `mikiri.json` lookup, which does not
// exist inside Android APK `lib/<abi>/` directories.

#include "mikiri/riichi/mjai_session.hpp"

#include <array>
#include <map>
#include <stdexcept>
#include <string>

namespace mikiri::riichi {
namespace {

using Bots = std::map<std::string, std::map<std::string, std::array<int32_t, 4>>>;

const Bots& bots() {
    static const Bots config = []() {
        static constexpr const char* kEmbeddedMikiriJson = R"JSON({
  "3": {
    "A": [12, 6, 1],
    "B": [8, 8, 1],
    "C": [6, 12, 1]
  },
  "4": {
    "A": [9, 3, 3, 1],
    "B": [6, 6, 6, 1],
    "C": [3, 3, 9, 1],
    "H": [3, 3, 9, 1]
  }
})JSON";
        const auto json = parse_json(kEmbeddedMikiriJson);
        Bots out;
        for (int players : {3, 4}) {
            const auto key = std::to_string(players);
            for (const auto& [id, values] : json.at(key).as_object()) {
                const auto& row = values.as_array();
                if (row.size() != static_cast<size_t>(players)) {
                    throw std::runtime_error("mikiri: wrong bot dimensions in embedded mikiri.json");
                }
                auto& weights = out[key][id];
                for (int i = 0; i < players; ++i) weights[i] = row[i].as_i32();
            }
        }
        return out;
    }();
    return config;
}

}  // namespace

const char* bot_id(int32_t players, size_t index) {
    const auto& table = bots().at(std::to_string(players));
    return index < table.size() ? std::next(table.begin(), index)->first.c_str() : nullptr;
}

void load_bots() { (void)bots(); }

std::array<int32_t, 4> bot_weights(int32_t players, const std::string& id) {
    const auto& table = bots().at(std::to_string(players));
    const auto bot = table.find(id);
    if (bot == table.end()) throw std::runtime_error("mikiri: unknown bot for table in embedded mikiri.json");
    return bot->second;
}

}  // namespace mikiri::riichi
