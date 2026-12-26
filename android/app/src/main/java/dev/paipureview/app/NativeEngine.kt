package dev.paipureview.app

object NativeEngine {
    val isLoaded: Boolean = try {
        System.loadLibrary("paipu_native")
        nativePing() == 2026
    } catch (_: Throwable) {
        false
    }

    val isMikiriLoaded: Boolean = try {
        System.loadLibrary("mikiri_jni")
        nativeMikiriPing() == 2613
    } catch (_: Throwable) {
        false
    }

    external fun nativePing(): Int

    external fun nativePrismLoad(modelJson: String, weightsPath: String): Long
    external fun nativePrismEvalRound(handle: Long, reqJson: String): String
    external fun nativePrismEvalWhatIf(handle: Long, reqJson: String): String
    external fun nativePrismFree(handle: Long)

    external fun nativePxrLoadPt(ptPath: String): Long
    external fun nativePxrEvalRound(handle: Long, reqJson: String): String
    external fun nativePxrEvalWhatIf(handle: Long, reqJson: String): String
    external fun nativePxrFree(handle: Long)

    external fun nativeMikiriPing(): Int
    external fun nativeMikiriLoad(modelPath: String): Long
    external fun nativeMikiriFree(handle: Long)
    external fun nativeMikiriEvalRoundBatch(
        handle: Long,
        seat: Int,
        eastOnly: Boolean,
        bot: String,
        topK: Int,
        withOutcome: Boolean,
        maskPrivate: Boolean,
        eventsJson: String,
    ): String
    external fun nativeMikiriEvalWhatIf(
        handle: Long,
        seat: Int,
        eastOnly: Boolean,
        bot: String,
        topK: Int,
        maskPrivate: Boolean,
        eventsJson: String,
    ): String
}
