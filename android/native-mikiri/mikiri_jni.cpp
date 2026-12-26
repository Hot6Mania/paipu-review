// Android JNI bridge for `libmikiri_jni.so` -> `dev.paipureview.app.NativeEngine`.
// Provides native ARM64 NEON / ARMv7 execution for Miai (Mikiri) round-batched reviews and What-If.

#include "mikiri_batch.hpp"

#include <jni.h>

#include <cstdint>
#include <exception>
#include <sstream>
#include <string>

namespace {

std::string jstring_to_std(JNIEnv* env, jstring js) {
    if (!env || !js) return {};
    const char* chars = env->GetStringUTFChars(js, nullptr);
    if (!chars) return {};
    std::string out(chars);
    env->ReleaseStringUTFChars(js, chars);
    return out;
}

jstring std_to_jstring(JNIEnv* env, const std::string& s) {
    if (!env) return nullptr;
    return env->NewStringUTF(s.c_str());
}

std::string escape_json_str(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 8);
    out.push_back('"');
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') {
            out.push_back('\\');
            out.push_back(static_cast<char>(c));
        } else if (c == '\n') {
            out += "\\n";
        } else if (c == '\r') {
            out += "\\r";
        } else if (c == '\t') {
            out += "\\t";
        } else if (c < 0x20) {
            out.push_back(' ');
        } else {
            out.push_back(static_cast<char>(c));
        }
    }
    out.push_back('"');
    return out;
}

std::string ok_envelope(const std::string& payload_json) {
    return "{\"ok\":true,\"data\":" + payload_json + "}";
}

std::string err_envelope(const std::string& msg) {
    return "{\"ok\":false,\"error\":" + escape_json_str(msg) + "}";
}

}  // namespace

extern "C" {

JNIEXPORT jint JNICALL Java_dev_paipureview_app_NativeEngine_nativeMikiriPing(
    JNIEnv*, jclass
) {
    return 2613;
}

JNIEXPORT jlong JNICALL Java_dev_paipureview_app_NativeEngine_nativeMikiriLoad(
    JNIEnv* env, jclass, jstring model_path
) {
    try {
        const std::string path = jstring_to_std(env, model_path);
        if (path.empty()) return 0;
        auto handle = paipu::mikiri_native::load_model_file(path);
        return static_cast<jlong>(reinterpret_cast<uintptr_t>(handle.release()));
    } catch (...) {
        return 0;
    }
}

JNIEXPORT void JNICALL Java_dev_paipureview_app_NativeEngine_nativeMikiriFree(
    JNIEnv*, jclass, jlong handle_ptr
) {
    if (handle_ptr != 0) {
        auto* h = reinterpret_cast<paipu::mikiri_native::ModelHandle*>(static_cast<uintptr_t>(handle_ptr));
        delete h;
    }
}

JNIEXPORT jstring JNICALL Java_dev_paipureview_app_NativeEngine_nativeMikiriEvalRoundBatch(
    JNIEnv* env,
    jclass,
    jlong handle_ptr,
    jint seat,
    jboolean east_only,
    jstring bot,
    jint top_k,
    jboolean with_outcome,
    jboolean mask_private,
    jstring events_json
) {
    if (handle_ptr == 0) {
        return std_to_jstring(env, err_envelope("Mikiri handle is null"));
    }
    try {
        const auto* h = reinterpret_cast<const paipu::mikiri_native::ModelHandle*>(static_cast<uintptr_t>(handle_ptr));
        const std::string bot_str = jstring_to_std(env, bot);
        const std::string ev_str = jstring_to_std(env, events_json);
        const std::string payload = paipu::mikiri_native::eval_round_batch_json(
            *h,
            static_cast<int32_t>(seat),
            east_only != JNI_FALSE,
            bot_str,
            static_cast<int32_t>(top_k),
            with_outcome != JNI_FALSE,
            mask_private != JNI_FALSE,
            ev_str
        );
        return std_to_jstring(env, ok_envelope(payload));
    } catch (const std::exception& e) {
        return std_to_jstring(env, err_envelope(e.what()));
    } catch (...) {
        return std_to_jstring(env, err_envelope("Unknown native Mikiri error"));
    }
}

JNIEXPORT jstring JNICALL Java_dev_paipureview_app_NativeEngine_nativeMikiriEvalWhatIf(
    JNIEnv* env,
    jclass,
    jlong handle_ptr,
    jint seat,
    jboolean east_only,
    jstring bot,
    jint top_k,
    jboolean mask_private,
    jstring events_json
) {
    if (handle_ptr == 0) {
        return std_to_jstring(env, err_envelope("Mikiri handle is null"));
    }
    try {
        const auto* h = reinterpret_cast<const paipu::mikiri_native::ModelHandle*>(static_cast<uintptr_t>(handle_ptr));
        const std::string bot_str = jstring_to_std(env, bot);
        const std::string ev_str = jstring_to_std(env, events_json);
        const std::string payload = paipu::mikiri_native::eval_whatif_json(
            *h,
            static_cast<int32_t>(seat),
            east_only != JNI_FALSE,
            bot_str,
            static_cast<int32_t>(top_k),
            mask_private != JNI_FALSE,
            ev_str
        );
        return std_to_jstring(env, ok_envelope(payload));
    } catch (const std::exception& e) {
        return std_to_jstring(env, err_envelope(e.what()));
    } catch (...) {
        return std_to_jstring(env, err_envelope("Unknown native Mikiri What-If error"));
    }
}

}  // extern "C"
