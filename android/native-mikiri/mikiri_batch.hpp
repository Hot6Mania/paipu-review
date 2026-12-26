#pragma once

#include "mikiri/core/model.hpp"

#include <cstdint>
#include <memory>
#include <string>
#include <string_view>

namespace paipu::mikiri_native {

struct ModelHandle {
    std::shared_ptr<const mikiri::MikiriModel> model;
};

// Loads a `mikiri_v1` `.safetensors` file from disk. Immutable & thread-safe across concurrent calls.
std::unique_ptr<ModelHandle> load_model_file(const std::string& path);

// Evaluates all events of a single round for one seat in a single batched Transformer pass.
// Returns JSON array: `[{"ev_idx":int,"step":<StepAnalysisResult>}, ...]` for all acted frames.
// Thread-safe: concurrent calls may share the same `ModelHandle`.
std::string eval_round_batch_json(
    const ModelHandle& handle,
    int32_t seat,
    bool east_only,
    const std::string& bot,
    int32_t top_k,
    bool with_outcome,
    bool mask_private,
    std::string_view events_json
);

// Evaluates a What-If event prefix for one seat, batching prefix[0..N-2] without outcome
// and evaluating prefix[N-1] with outcome. Returns a single `<StepAnalysisResult>` JSON object.
std::string eval_whatif_json(
    const ModelHandle& handle,
    int32_t seat,
    bool east_only,
    const std::string& bot,
    int32_t top_k,
    bool mask_private,
    std::string_view events_json
);

}  // namespace paipu::mikiri_native
