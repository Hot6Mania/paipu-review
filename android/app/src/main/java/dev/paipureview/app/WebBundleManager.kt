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
 * Production safety guarantees:
 * 1. Versioned immutable bundle directories (`files/web_ota/bundles/v_<ver>_<ts>/`) so an active
 *    session never encounters missing lazy chunks during a background update.
 * 2. Strict GitHub Releases SHA-256 + byte-length verification and Zip-Slip/size/count checks
 *    BEFORE touching `active_meta.json`. Failed downloads never bump the reported version.
 * 3. Automatic boot-health verification (`markBootHealthy()`) with self-healing rollback:
 *    if an unconfirmed OTA fails to finish booting (watchdog timeout or repeated crash), it
 *    automatically rolls back to the previous healthy OTA or the APK's built-in `assets/www`
 *    and blacklists that broken OTA version so it won't loop.
 */
object WebBundleManager {
    private const val OTA_DIR_NAME = "web_ota"
    private const val BUNDLES_DIR_NAME = "bundles"
    private const val META_FILE_NAME = "active_meta.json"
    private const val PREFS_NAME = "paipu_web_ota_prefs"
    private const val KEY_BLACKLISTED_VERSIONS = "blacklisted_ota_versions"
    private const val MAX_ZIP_BYTES = 32L * 1024L * 1024L
    private const val MAX_EXTRACTED_BYTES = 64L * 1024L * 1024L
    private const val MAX_ENTRIES = 1200
    private const val MAX_UNCONFIRMED_BOOT_ATTEMPTS = 2

    private val lock = Any()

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
        val dirName: String,
        val nativeRev: String,
        val baseVersionCode: Int,
        val sha256: String,
        val bootConfirmed: Boolean,
        val bootAttempts: Int,
        val prevVersion: String,
        val prevDirName: String,
        val prevSha256: String,
    )

    private fun rootDir(ctx: Context): File = File(ctx.applicationContext.filesDir, OTA_DIR_NAME)
    private fun bundlesDir(ctx: Context): File = File(rootDir(ctx), BUNDLES_DIR_NAME)
    private fun metaFile(ctx: Context): File = File(rootDir(ctx), META_FILE_NAME)

    private fun safeBundleDir(ctx: Context, dirName: String): File? {
        if (dirName.isBlank() || dirName.contains("/") || dirName.contains("\\") || dirName.contains("..")) {
            return null
        }
        val base = bundlesDir(ctx)
        val dir = File(base, dirName)
        return try {
            val baseCanon = base.canonicalPath + File.separator
            if (dir.isDirectory && dir.canonicalPath.startsWith(baseCanon) && File(dir, "index.html").isFile) {
                dir
            } else {
                null
            }
        } catch (_: Throwable) {
            null
        }
    }

    private fun writeMetaLocked(ctx: Context, meta: ActiveMeta?) {
        val root = rootDir(ctx).apply { mkdirs() }
        val mf = metaFile(ctx)
        if (meta == null) {
            try { mf.delete() } catch (_: Throwable) {}
            cachedMeta = null
            metaLoaded = true
            return
        }
        val obj = JSONObject()
            .put("version", meta.version)
            .put("dirName", meta.dirName)
            .put("nativeRev", meta.nativeRev)
            .put("baseVersionCode", meta.baseVersionCode)
            .put("sha256", meta.sha256)
            .put("bootConfirmed", meta.bootConfirmed)
            .put("bootAttempts", meta.bootAttempts)
            .put("prevVersion", meta.prevVersion)
            .put("prevDirName", meta.prevDirName)
            .put("prevSha256", meta.prevSha256)
        val tmp = File(root, "$META_FILE_NAME.tmp")
        tmp.writeText(obj.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(mf)) {
            mf.writeText(obj.toString(), Charsets.UTF_8)
            try { tmp.delete() } catch (_: Throwable) {}
        }
        cachedMeta = meta
        metaLoaded = true
    }

    private fun readMeta(ctx: Context): ActiveMeta? {
        if (metaLoaded) return cachedMeta
        synchronized(lock) {
            if (metaLoaded) return cachedMeta
            val f = metaFile(ctx)
            val parsed = try {
                if (!f.isFile) {
                    null
                } else {
                    val obj = JSONObject(f.readText(Charsets.UTF_8))
                    val ver = obj.optString("version", "").trim()
                    val dirName = obj.optString("dirName", "").trim()
                    val rev = obj.optString("nativeRev", "").trim()
                    val baseCode = obj.optInt("baseVersionCode", -1)
                    val sha = obj.optString("sha256", "").trim()
                    val bootConfirmed = obj.optBoolean("bootConfirmed", true)
                    val bootAttempts = obj.optInt("bootAttempts", 0).coerceAtLeast(0)
                    val prevVersion = obj.optString("prevVersion", "").trim()
                    val prevDirName = obj.optString("prevDirName", "").trim()
                    val prevSha256 = obj.optString("prevSha256", "").trim()
                    if (
                        ver.isNotEmpty() &&
                        dirName.isNotEmpty() &&
                        rev == BuildConfig.NATIVE_REV &&
                        baseCode == BuildConfig.VERSION_CODE &&
                        SelfUpdater.compareSemver(ver, BuildConfig.VERSION_NAME) > 0 &&
                        safeBundleDir(ctx, dirName) != null
                    ) {
                        ActiveMeta(
                            version = ver,
                            dirName = dirName,
                            nativeRev = rev,
                            baseVersionCode = baseCode,
                            sha256 = sha,
                            bootConfirmed = bootConfirmed,
                            bootAttempts = bootAttempts,
                            prevVersion = prevVersion,
                            prevDirName = prevDirName,
                            prevSha256 = prevSha256,
                        )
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

    fun isVersionBlacklisted(ctx: Context, version: String): Boolean {
        return try {
            val prefs = ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val set = prefs.getStringSet(KEY_BLACKLISTED_VERSIONS, emptySet()) ?: emptySet()
            val key = "${BuildConfig.VERSION_CODE}:${BuildConfig.NATIVE_REV}:$version"
            key in set
        } catch (_: Throwable) {
            false
        }
    }

    private fun blacklistVersion(ctx: Context, version: String) {
        try {
            val prefs = ctx.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val prev = prefs.getStringSet(KEY_BLACKLISTED_VERSIONS, emptySet()) ?: emptySet()
            val next = HashSet(prev)
            next.add("${BuildConfig.VERSION_CODE}:${BuildConfig.NATIVE_REV}:$version")
            prefs.edit().putStringSet(KEY_BLACKLISTED_VERSIONS, next).apply()
        } catch (_: Throwable) {
        }
    }

    /**
     * Purges stale OTA bundles after a full APK upgrade, removes leftover temp files, and
     * automatically rolls back an unconfirmed OTA if it failed repeated boots.
     */
    fun prepareOnStartup(ctx: Context): Boolean {
        synchronized(lock) {
            val root = rootDir(ctx)
            if (!root.exists()) return false
            metaLoaded = false
            var rolledBack = false
            val cur = readMeta(ctx)
            if (cur == null) {
                // APK upgraded or invalid metadata: clean all legacy/stale OTA directories
                try {
                    bundlesDir(ctx).deleteRecursively()
                    File(root, "active").deleteRecursively()
                    File(root, "prev").deleteRecursively()
                    metaFile(ctx).delete()
                } catch (_: Throwable) {
                }
                cachedMeta = null
                metaLoaded = true
            } else if (!cur.bootConfirmed && cur.bootAttempts >= MAX_UNCONFIRMED_BOOT_ATTEMPTS) {
                // Previous boot attempts with this OTA never reached markBootHealthy() -> rollback!
                rolledBack = rollbackLocked(ctx, cur)
            } else if (!cur.bootConfirmed) {
                // Record this boot attempt before WebView loads the unconfirmed bundle
                writeMetaLocked(ctx, cur.copy(bootAttempts = cur.bootAttempts + 1))
            }

            // Prune unused bundle directories (keep active + rollback target only)
            val activeNow = readMeta(ctx)
            val keepNames = buildSet {
                if (activeNow != null) {
                    add(activeNow.dirName)
                    if (activeNow.prevDirName.isNotEmpty()) add(activeNow.prevDirName)
                }
            }
            bundlesDir(ctx).listFiles()?.forEach { child ->
                if (child.name !in keepNames) {
                    try { child.deleteRecursively() } catch (_: Throwable) {}
                }
            }
            // Clean legacy active/prev and temp zip/staging files
            root.listFiles()?.forEach { child ->
                if (
                    child.name == "active" ||
                    child.name == "prev" ||
                    child.name.startsWith("staging_") ||
                    child.name.endsWith(".zip") ||
                    child.name.endsWith(".part")
                ) {
                    try { child.deleteRecursively() } catch (_: Throwable) {}
                }
            }
            return rolledBack
        }
    }

    /**
     * Called when an unconfirmed OTA is about to be reloaded in-place (before WebView reload).
     */
    fun isPendingBootConfirmation(ctx: Context): Boolean {
        val m = readMeta(ctx) ?: return false
        return !m.bootConfirmed
    }

    /**
     * Called by frontend JS (`PaipuAndroid.markWebBootHealthy()`) once the SPA finishes booting.
     * Permanently confirms the active OTA bundle and clears its pending rollback state.
     */
    fun markBootHealthy(ctx: Context) {
        synchronized(lock) {
            val cur = readMeta(ctx) ?: return
            if (cur.bootConfirmed && cur.bootAttempts == 0) return
            writeMetaLocked(ctx, cur.copy(bootConfirmed = true, bootAttempts = 0))
        }
    }

    /**
     * Called by MainActivity's boot watchdog if an unconfirmed OTA fails to signal health within
     * timeout. Blacklists the broken version and rolls back to the previous bundle or APK assets.
     */
    fun rollbackUnhealthyBundle(ctx: Context): Boolean {
        synchronized(lock) {
            val cur = readMeta(ctx) ?: return false
            if (cur.bootConfirmed) return false
            return rollbackLocked(ctx, cur)
        }
    }

    private fun rollbackLocked(ctx: Context, bad: ActiveMeta): Boolean {
        blacklistVersion(ctx, bad.version)
        val hasValidPrev =
            bad.prevVersion.isNotEmpty() &&
                bad.prevDirName.isNotEmpty() &&
                SelfUpdater.compareSemver(bad.prevVersion, BuildConfig.VERSION_NAME) > 0 &&
                safeBundleDir(ctx, bad.prevDirName) != null

        if (hasValidPrev) {
            writeMetaLocked(
                ctx,
                ActiveMeta(
                    version = bad.prevVersion,
                    dirName = bad.prevDirName,
                    nativeRev = bad.nativeRev,
                    baseVersionCode = bad.baseVersionCode,
                    sha256 = bad.prevSha256,
                    bootConfirmed = true,
                    bootAttempts = 0,
                    prevVersion = "",
                    prevDirName = "",
                    prevSha256 = "",
                ),
            )
        } else {
            writeMetaLocked(ctx, null)
        }
        try {
            safeBundleDir(ctx, bad.dirName)?.deleteRecursively()
        } catch (_: Throwable) {
        }
        return true
    }

    fun isOtaActive(ctx: Context): Boolean = readMeta(ctx) != null

    fun effectiveVersion(ctx: Context): String {
        val meta = readMeta(ctx)
        return meta?.version ?: BuildConfig.VERSION_NAME
    }

    /**
     * Resolves an already-validated asset path (from [NativeInput.assetPath], e.g. `/index.html` or
     * `/assets/index-abc.js`) against the active immutable OTA directory.
     */
    fun resolveActiveFile(ctx: Context, assetPath: String): File? {
        val meta = readMeta(ctx) ?: return null
        val rel = assetPath.trimStart('/')
        if (rel.isEmpty() || rel.contains("..")) return null
        val base = safeBundleDir(ctx, meta.dirName) ?: return null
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
     * Downloads, SHA-256 verifies, safely extracts into a versioned immutable directory, and
     * atomically activates the OTA web bundle with pending boot-health verification.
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
        val bundles = bundlesDir(ctx).apply { mkdirs() }
        val safeVer = version.replace(Regex("[^0-9A-Za-z._-]"), "_")
        val dirName = "v_${safeVer}_${System.currentTimeMillis()}"
        val zipFile = File(root, "ota-$safeVer.zip")
        val stagingDir = File(root, "staging_$dirName")
        val finalBundleDir = File(bundles, dirName)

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

            if (!File(stagingDir, "index.html").isFile || !File(stagingDir, "assets").isDirectory) {
                throw IOException("웹 번들 구조가 올바르지 않습니다.")
            }
            if (!stagingDir.renameTo(finalBundleDir)) {
                throw IOException("웹 번들 배치에 실패했습니다.")
            }

            synchronized(lock) {
                val prev = readMeta(ctx)
                val keepPrev = prev != null && prev.bootConfirmed && safeBundleDir(ctx, prev.dirName) != null
                writeMetaLocked(
                    ctx,
                    ActiveMeta(
                        version = version,
                        dirName = dirName,
                        nativeRev = BuildConfig.NATIVE_REV,
                        baseVersionCode = BuildConfig.VERSION_CODE,
                        sha256 = expected.sha256,
                        bootConfirmed = false,
                        bootAttempts = 1,
                        prevVersion = if (keepPrev) prev!!.version else "",
                        prevDirName = if (keepPrev) prev!!.dirName else "",
                        prevSha256 = if (keepPrev) prev!!.sha256 else "",
                    ),
                )
            }

            otaState = "idle"
            otaVersion = ""
            otaProgress = 0
            otaError = ""
            onStateChanged()
        } catch (t: Throwable) {
            try { if (finalBundleDir.exists()) finalBundleDir.deleteRecursively() } catch (_: Throwable) {}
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
