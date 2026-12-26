// Host CLI harness for testing & verifying `mikiri_batch.cpp` 1:1 parity against `mikiri.wasm`.
// Usage:
//   mikiri_parity_cli round <model.safetensors> <seat> <east_only:0|1> <bot> <top_k> <with_outcome:0|1> <mask_private:0|1> <events.json>
//   mikiri_parity_cli whatif <model.safetensors> <seat> <east_only:0|1> <bot> <top_k> <mask_private:0|1> <events.json>

#include "mikiri_batch.hpp"

#include <cstdlib>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>

int main(int argc, char** argv) {
    if (argc < 9) {
        std::cerr << "Usage: mikiri_parity_cli <round|whatif> <model> <seat> <east_only> <bot> <top_k> [with_outcome] <mask_private> <events.json>\n";
        return 2;
    }
    try {
        const std::string mode = argv[1];
        const std::string model_path = argv[2];
        const int32_t seat = std::stoi(argv[3]);
        const bool east_only = std::stoi(argv[4]) != 0;
        const std::string bot = argv[5];
        const int32_t top_k = std::stoi(argv[6]);

        auto handle = paipu::mikiri_native::load_model_file(model_path);

        if (mode == "round") {
            if (argc < 10) return 2;
            const bool with_outcome = std::stoi(argv[7]) != 0;
            const bool mask_private = std::stoi(argv[8]) != 0;
            std::ifstream ifs(argv[9]);
            if (!ifs) {
                std::cerr << "Failed to open events file: " << argv[9] << "\n";
                return 1;
            }
            const std::string events_json((std::istreambuf_iterator<char>(ifs)), {});
            std::cout << paipu::mikiri_native::eval_round_batch_json(
                *handle, seat, east_only, bot, top_k, with_outcome, mask_private, events_json
            ) << "\n";
            return 0;
        }
        if (mode == "whatif") {
            const bool mask_private = std::stoi(argv[7]) != 0;
            std::ifstream ifs(argv[8]);
            if (!ifs) {
                std::cerr << "Failed to open events file: " << argv[8] << "\n";
                return 1;
            }
            const std::string events_json((std::istreambuf_iterator<char>(ifs)), {});
            std::cout << paipu::mikiri_native::eval_whatif_json(
                *handle, seat, east_only, bot, top_k, mask_private, events_json
            ) << "\n";
            return 0;
        }
        std::cerr << "Unknown mode: " << mode << "\n";
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "ERROR: " << e.what() << "\n";
        return 1;
    }
}
