#include "mikiri_c_bridge.hpp"
#include "mikiri_batch.hpp"

#include <cstring>
#include <exception>
#include <new>
#include <string_view>
#include <string>

namespace {

char* dup_string(std::string_view s) noexcept {
    if (s.size() == std::string_view::npos) return nullptr;
    char* out = new (std::nothrow) char[s.size() + 1];
    if (!out) return nullptr;
    std::memcpy(out, s.data(), s.size());
    out[s.size()] = '\0';
    return out;
}

void set_err(char** out_err, std::string_view msg) noexcept {
    if (out_err) {
        *out_err = dup_string(msg);
    }
}

}  // namespace

#if !defined(_M_X64) && !defined(_M_AMD64) && !defined(__x86_64__) && !defined(__amd64__)
extern "C" const char* mikiri_desktop_active_isa(void) {
#if defined(__aarch64__) || defined(_M_ARM64)
    return "NEON";
#else
    return "CPU";
#endif
}
#endif

extern "C" {

void* mikiri_desktop_load_file(const char* path, char** out_err) {
    if (out_err) *out_err = nullptr;
    try {
        if (!path || !path[0]) {
            set_err(out_err, "Model path is empty");
            return nullptr;
        }
        auto h = paipu::mikiri_native::load_model_file(path);
        return h.release();
    } catch (const std::exception& e) {
        set_err(out_err, e.what());
        return nullptr;
    } catch (...) {
        set_err(out_err, "Unknown C++ error loading Mikiri model");
        return nullptr;
    }
}

void mikiri_desktop_free_model(void* handle) {
    if (handle) {
        delete static_cast<paipu::mikiri_native::ModelHandle*>(handle);
    }
}

char* mikiri_desktop_eval_round_batch(
    const void* handle,
    int32_t seat,
    int32_t east_only,
    const char* bot,
    int32_t top_k,
    int32_t with_outcome,
    int32_t mask_private,
    const char* events_json,
    char** out_err
) {
    if (out_err) *out_err = nullptr;
    if (!handle) {
        set_err(out_err, "Mikiri model handle is null");
        return nullptr;
    }
    try {
        const auto* h = static_cast<const paipu::mikiri_native::ModelHandle*>(handle);
        const std::string res = paipu::mikiri_native::eval_round_batch_json(
            *h,
            seat,
            east_only != 0,
            bot ? bot : "B",
            top_k,
            with_outcome != 0,
            mask_private != 0,
            events_json ? events_json : "[]"
        );
        return dup_string(res);
    } catch (const std::exception& e) {
        set_err(out_err, e.what());
        return nullptr;
    } catch (...) {
        set_err(out_err, "Unknown C++ error during Mikiri round eval");
        return nullptr;
    }
}

char* mikiri_desktop_eval_whatif(
    const void* handle,
    int32_t seat,
    int32_t east_only,
    const char* bot,
    int32_t top_k,
    int32_t mask_private,
    const char* events_json,
    char** out_err
) {
    if (out_err) *out_err = nullptr;
    if (!handle) {
        set_err(out_err, "Mikiri model handle is null");
        return nullptr;
    }
    try {
        const auto* h = static_cast<const paipu::mikiri_native::ModelHandle*>(handle);
        const std::string res = paipu::mikiri_native::eval_whatif_json(
            *h,
            seat,
            east_only != 0,
            bot ? bot : "B",
            top_k,
            mask_private != 0,
            events_json ? events_json : "[]"
        );
        return dup_string(res);
    } catch (const std::exception& e) {
        set_err(out_err, e.what());
        return nullptr;
    } catch (...) {
        set_err(out_err, "Unknown C++ error during Mikiri What-If eval");
        return nullptr;
    }
}

void mikiri_desktop_free_string(char* ptr) {
    delete[] ptr;
}

}  // extern "C"
