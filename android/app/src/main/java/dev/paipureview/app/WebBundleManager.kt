package dev.paipureview.app

import android.content.Context
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.zip.ZipInputStream

/**
 * Atomic, SHA-256-verified Over-The-Air (OTA) web bundle manager for seamless Android updates.
 *
 * When a GitHub Release contains `paipu-review-web-v<ver>-n<BuildConfig.NATIVE_REV>.zip`
 * (meaning zero Kotlin / Rust / C++ / Manifest native changes compared to the installed APK),
 * this manager downloads the tiny web bundle (~1-2MB) in the background, verifies its SHA-256
 * digest against GitHub Releases metadata, extracts it safely into a staging directory, and
 * atomically swaps it into `files/web_ota/active/`.
 *
 * MainActivity serves assets from `web_ota/active/` first and falls back to the APK's bundled
 * `assets/www/`, allowing zero-prompt instant restarts without launching Android's APK installer.
 */
object WebBundleManager {
    private const val OTA_DIR_NAME = "web_ota"
    private const val ACTIVE_DIR_NAME = "active"
    private const val PREV_DIR_NAME = "prev"
    private const val META_FILE_NAME = "active_meta.json"
    private const val MAX_ZIP_BYTES = 32L * 1024L * 1024L
    private const val MAX_EXTRACTED_BYTES = 64L * 1024L * 1024L
    private const val MAX_ENTRIES = 1200

    private val swapLock = Any()

    @Volatile
    private var cachedMeta: ActiveMeta? = null

    @Volatile
    private var metaLoaded = false

    @Volatile
    var otaBusy: Boolean = false
        private set

    @Volatile
    var otaState: String = "idle" // idle | downloading | applying | error
        private set

    @Volatile
    var otaVersion: String = ""
        private set

    @Volatile
    var otaProgress: Int = 0
        private set

    @Volatile
    var otaError: String = ""
        private set

    private data class ActiveMeta(
        val version: String,
        val nativeRev: String,
        val baseVersionCode: Int,
        val sha256: String,
    )

    private fun rootDir(ctx: Context): File = File(ctx.applicationContext.filesDir, OTA_DIR_NAME)
    private fun activeDir(ctx: Context): File = File(rootDir(ctx), ACTIVE_DIR_NAME)
    private fun metaFile(ctx: Context): File = File(rootDir(ctx), META_FILE_NAME)

    private fun readMeta(ctx: Context): ActiveMeta? {
        if (metaLoaded) return cachedMeta
        synchronized(swapLock) {
            if (metaLoaded) return cachedMeta
            val f = metaFile(ctx)
            val parsed = try {
                if (!f.isFile) {
                    null
                } else {
                    val obj = JSONObject(f.readText(Charsets.UTF_8))
                    val ver = obj.optString("version", "").trim()
                    val rev = obj.optString("nativeRev", "").trim()
                    val baseCode = obj.optInt("baseVersionCode", -1)
                    val sha = obj.optString("sha256", "").trim()
                    val idxFile = File(activeDir(ctx), "index.html")
                    if (
                        ver.isNotEmpty() &&
                        rev == BuildConfig.NATIVE_REV &&
                        baseCode == BuildConfig.VERSION_CODE &&
                        SelfUpdater.compareSemver(ver, BuildConfig.VERSION_NAME) > 0 &&
                        idxFile.isFile
                    ) {
                        ActiveMeta(ver, rev, baseCode, sha)
                    } else {
                        null
                    }
                }
            } catch (_: Throwable) {
                null
            }
            cachedMeta = parsed
            metaLoaded = true
            return parsed
        }
    }

    /**
     * Purges stale OTA bundles after a full APK upgrade (when VERSION_CODE or NATIVE_REV changed).
     */
    fun cleanupIfStale(ctx: Context) {
        synchronized(swapLock) {
            val root = rootDir(ctx)
            if (!root.exists()) return
            metaLoaded = false
            val valid = readMeta(ctx)
            if (valid == null) {
                try {
                    activeDir(ctx).deleteRecursively()
                    File(root, PREV_DIR_NAME).deleteRecursively()
                    metaFile(ctx).delete()
                } catch (_: Throwable) {
                }
                cachedMeta = null
                metaLoaded = true
            }
            // Always clean leftover staging/zip temp files on boot
            root.listFiles()?.forEach { child ->
                if (child.name.startsWith("staging_") || child.name.endsWith(".zip") || child.name.endsWith(".part")) {
                    try {
                        child.deleteRecursively()
                    } catch (_: Throwable) {
                    }
                }
            }
        }
    }

    fun isOtaActive(ctx: Context): Boolean = readMeta(ctx) != null

    fun effectiveVersion(ctx: Context): String {
        val meta = readMeta(ctx)
        return meta?.version ?: BuildConfig.VERSION_NAME
    }

    /**
     * Resolves an already-validated asset path (from [NativeInput.assetPath], e.g. `/index.html` or
     * `/assets/index-abc.js`) against the active OTA directory. Returns null to fall back to APK assets.
     */
    fun resolveActiveFile(ctx: Context, assetPath: String): File? {
        if (readMeta(ctx) == null) return null
        val rel = assetPath.trimStart('/')
        if (rel.isEmpty() || rel.contains("..")) return null
        val base = activeDir(ctx)
        val candidate = File(base, rel)
        return try {
            val baseCanon = base.canonicalPath + File.separator
            if (candidate.isFile && candidate.canonicalPath.startsWith(baseCanon)) candidate else null
        } catch (_: Throwable) {
            null
        }
    }

    fun mimeTypeForAsset(assetPath: String): String {
        val low = assetPath.lowercase()
        return when {
            low.endsWith(".html") || low.endsWith(".htm") -> "text/html"
            low.endsWith(".js") || low.endsWith(".mjs") -> "text/javascript"
            low.endsWith(".css") -> "text/css"
            low.endsWith(".json") || low.endsWith(".webmanifest") -> "application/json"
            low.endsWith(".svg") -> "image/svg+xml"
            low.endsWith(".png") -> "image/png"
            low.endsWith(".jpg") || low.endsWith(".jpeg") -> "image/jpeg"
            low.endsWith(".webp") -> "image/webp"
            low.endsWith(".ico") -> "image/x-icon"
            low.endsWith(".wasm") -> "application/wasm"
            low.endsWith(".woff2") -> "font/woff2"
            low.endsWith(".woff") -> "font/woff"
            low.endsWith(".ttf") -> "font/ttf"
            low.endsWith(".mp3") -> "audio/mpeg"
            low.endsWith(".wav") -> "audio/wav"
            low.endsWith(".ogg") -> "audio/ogg"
            else -> "application/octet-stream"
        }
    }

    fun getOtaStateJson(): String? {
        if (otaState == "idle") return null
        return JSONObject()
            .put("state", otaState)
            .put("version", otaVersion)
            .put("progress", otaProgress)
            .put("error", otaError)
            .put("ready", false)
            .put("kind", "ota")
            .toString()
    }

    /**
     * Downloads, SHA-256 verifies, safely extracts, and atomically activates the OTA web bundle.
     * Runs on a background IO thread.
     */
    fun downloadAndActivate(
        ctx: Context,
        otaUrl: String,
        version: String,
        onProgress: (Int) -> Unit,
        onStateChanged: () -> Unit,
    ) {
        if (otaBusy) throw IllegalStateException("업데이트가 이미 진행 중입니다.")
        if (!SelfUpdater.isTrustedOtaUrl(ctx, otaUrl, version)) {
            throw SecurityException("공식 GitHub Releases 웹 번들만 적용할 수 있습니다.")
        }
        otaBusy = true
        otaState = "downloading"
        otaVersion = version
        otaProgress = 0
        otaError = ""
        onStateChanged()

        val root = rootDir(ctx).apply { mkdirs() }
        val safeVer = version.replace(Regex("[^0-9A-Za-z._-]"), "_")
        val zipFile = File(root, "ota-$safeVer.zip")
        val stagingDir = File(root, "staging_$safeVer")

        try {
            val expected = SelfUpdater.expectedOtaAsset(otaUrl, version)
            if (expected.size !in 1..MAX_ZIP_BYTES) {
                throw SecurityException("웹 번들 크기 제한 초과")
            }

            if (zipFile.exists()) zipFile.delete()
            downloadFileStrict(otaUrl, zipFile, expected.size) { pct ->
                otaProgress = pct
                onProgress(pct)
                onStateChanged()
            }

            if (!NativeInput.matchesFile(zipFile, expected.size, expected.sha256)) {
                throw SecurityException("웹 번들 SHA-256 무결성 검증 실패")
            }

            otaState = "applying"
            otaProgress = 100
            onProgress(100)
            onStateChanged()

            if (stagingDir.exists()) stagingDir.deleteRecursively()
            stagingDir.mkdirs()
            extractZipSafely(zipFile, stagingDir)

            if (!File(stagingDir, "index.html").isFile) {
                throw IOException("웹 번들에 index.html이 없습니다.")
            }

            synchronized(swapLock) {
                val live = activeDir(ctx)
                val prev = File(root, PREV_DIR_NAME)
                if (prev.exists()) prev.deleteRecursively()
                if (live.exists() && !live.renameTo(prev)) {
                    live.deleteRecursively()
                }
                if (!stagingDir.renameTo(live)) {
                    // Rollback previous active directory if rename fails
                    if (prev.exists()) prev.renameTo(live)
                    throw IOException("웹 번들 교체에 실패했습니다.")
                }
                val metaObj = JSONObject()
                    .put("version", version)
                    .put("nativeRev", BuildConfig.NATIVE_REV)
                    .put("baseVersionCode", BuildConfig.VERSION_CODE)
                    .put("sha256", expected.sha256)
                val tmpMeta = File(root, "$META_FILE_NAME.tmp")
                tmpMeta.writeText(metaObj.toString(), Charsets.UTF_8)
                if (!tmpMeta.renameTo(metaFile(ctx))) {
                    metaFile(ctx).writeText(metaObj.toString(), Charsets.UTF_8)
                    tmpMeta.delete()
                }
                cachedMeta = ActiveMeta(version, BuildConfig.NATIVE_REV, BuildConfig.VERSION_CODE, expected.sha256)
                metaLoaded = true
                if (prev.exists()) {
                    try { prev.deleteRecursively() } catch (_: Throwable) {}
                }
            }

            otaState = "idle"
            otaVersion = ""
            otaProgress = 0
            otaError = ""
            onStateChanged()
        } catch (t: Throwable) {
            otaState = "error"
            otaError = "웹 업데이트 적용에 실패했습니다."
            onStateChanged()
            throw t
        } finally {
            try { zipFile.delete() } catch (_: Throwable) {}
            try { if (stagingDir.exists()) stagingDir.deleteRecursively() } catch (_: Throwable) {}
            otaBusy = false
        }
    }

    private fun downloadFileStrict(
        urlStr: String,
        target: File,
        expectedSize: Long,
        onProgress: (Int) -> Unit,
    ) {
        var currentUrl = urlStr.trim()
        var redirects = 0
        var lastPct = -1
        while (true) {
            val u = URL(currentUrl)
            if (!SelfUpdater.trustedDownload(u)) {
                throw SecurityException("허용되지 않은 다운로드 호스트입니다: ${u.host}")
            }
            val conn = (u.openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = 45_000
                setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location")
                        ?: throw IOException("리다이렉트 위치 없음")
                    if (++redirects > 5) throw IOException("리다이렉트 횟수 초과")
                    currentUrl = URL(u, loc).toString()
                    continue
                }
                if (code != 200) throw IOException("웹 번들 다운로드 실패 (HTTP $code)")
                val contentLen = conn.contentLengthLong
                if (contentLen >= 0 && contentLen != expectedSize) {
                    throw SecurityException("웹 번들 길이 불일치")
                }
                var downloaded = 0L
                conn.inputStream.use { input ->
                    FileOutputStream(target).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            if (n > expectedSize - downloaded) {
                                throw SecurityException("웹 번들 크기 초과")
                            }
                            out.write(buf, 0, n)
                            downloaded += n
                            val pct = ((downloaded * 100L) / expectedSize).toInt().coerceIn(0, 99)
                            if (pct != lastPct) {
                                lastPct = pct
                                onProgress(pct)
                            }
                        }
                        out.flush()
                    }
                }
                if (downloaded != expectedSize) {
                    throw IOException("웹 번들 다운로드가 중단되었습니다 ($downloaded/$expectedSize)")
                }
                return
            } finally {
                conn.disconnect()
            }
        }
    }

    private fun extractZipSafely(zipFile: File, destDir: File) {
        val destCanon = destDir.canonicalPath + File.separator
        var entries = 0
        var totalBytes = 0L
        ZipInputStream(BufferedInputStream(FileInputStream(zipFile))).use { zis ->
            val buf = ByteArray(32 * 1024)
            while (true) {
                val entry = zis.nextEntry ?: break
                entries += 1
                if (entries > MAX_ENTRIES) throw SecurityException("웹 번들 파일 개수 초과")
                val rawName = entry.name.replace('\\', '/').trimStart('/')
                if (rawName.isEmpty() || rawName.contains("..")) {
                    throw SecurityException("허용되지 않은 압축 경로")
                }
                val outFile = File(destDir, rawName)
                val outCanon = outFile.canonicalPath
                if (!outCanon.startsWith(destCanon)) {
                    throw SecurityException("경로 이탈 차단")
                }
                if (entry.isDirectory) {
                    outFile.mkdirs()
                } else {
                    outFile.parentFile?.mkdirs()
                    FileOutputStream(outFile).use { fos ->
                        while (true) {
                            val n = zis.read(buf)
                            if (n <= 0) break
                            totalBytes += n
                            if (totalBytes > MAX_EXTRACTED_BYTES) {
                                throw SecurityException("웹 번들 압축 해제 크기 초과")
                            }
                            fos.write(buf, 0, n)
                        }
                        fos.flush()
                    }
                }
                zis.closeEntry()
            }
        }
    }
}
