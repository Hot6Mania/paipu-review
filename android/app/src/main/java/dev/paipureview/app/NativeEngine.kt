package dev.paipureview.app

object NativeEngine {
    val isLoaded: Boolean = try {
        System.loadLibrary("paipu_native")
        nativePing() == 2026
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
}
