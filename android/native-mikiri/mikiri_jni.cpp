// Android JNI bridge for `libmikiri_jni.so` -> `dev.paipureview.app.NativeEngine`.
// Provides native ARM64 NEON / ARMv7 execution for Miai (Mikiri) round-batched reviews and What-If.

#include "mikiri_batch.hpp"

#include <jni.h>

#include <cstdint>
#include <exception>
#include <stdexcept>
#include <string>

namespace {

std::string jstring_to_std(JNIEnv* env, jstring js, jsize max_bytes) {
    if (!env || !js || env->ExceptionCheck()) throw std::invalid_argument("Missing JNI input");
    const jsize units = env->GetStringLength(js);
    if (units <= 0 || units > max_bytes) throw std::length_error("Invalid JNI input length");
    const jsize bytes = env->GetStringUTFLength(js);
    if (bytes <= 0 || bytes > max_bytes) throw std::length_error("JNI input too large");
    const char* chars = env->GetStringUTFChars(js, nullptr);
    if (!chars) throw std::runtime_error("Cannot access JNI string");
    struct ReleaseChars {
        JNIEnv* env;
        jstring input;
        const char* chars;
        ~ReleaseChars() { env->ReleaseStringUTFChars(input, chars); }
    } guard{env, js, chars};
    return std::string(chars, static_cast<size_t>(bytes));
}

jstring std_to_jstring(JNIEnv* env, const char* s) {
    if (!env || env->ExceptionCheck()) return nullptr;
    return env->NewStringUTF(s);
}

std::string ok_envelope(const std::string& payload_json) {
    return "{\"ok\":true,\"data\":" + payload_json + "}";
}

jstring failure(JNIEnv* env) {
    return std_to_jstring(env, R"({"ok":false,"error":"Invalid Mikiri request or model"})");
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
        const std::string path = jstring_to_std(env, model_path, 4096);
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
        return failure(env);
    }
    try {
        const auto* h = reinterpret_cast<const paipu::mikiri_native::ModelHandle*>(static_cast<uintptr_t>(handle_ptr));
        const std::string bot_str = jstring_to_std(env, bot, 8);
        const std::string ev_str = jstring_to_std(env, events_json, 4 * 1024 * 1024);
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
        return std_to_jstring(env, ok_envelope(payload).c_str());
    } catch (...) {
        return failure(env);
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
        return failure(env);
    }
    try {
        const auto* h = reinterpret_cast<const paipu::mikiri_native::ModelHandle*>(static_cast<uintptr_t>(handle_ptr));
        const std::string bot_str = jstring_to_std(env, bot, 8);
        const std::string ev_str = jstring_to_std(env, events_json, 4 * 1024 * 1024);
        const std::string payload = paipu::mikiri_native::eval_whatif_json(
            *h,
            static_cast<int32_t>(seat),
            east_only != JNI_FALSE,
            bot_str,
            static_cast<int32_t>(top_k),
            mask_private != JNI_FALSE,
            ev_str
        );
        return std_to_jstring(env, ok_envelope(payload).c_str());
    } catch (...) {
        return failure(env);
    }
}

}  // extern "C"
