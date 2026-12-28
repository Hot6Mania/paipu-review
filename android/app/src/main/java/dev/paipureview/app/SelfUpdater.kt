package dev.paipureview.app

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * Store-free Android APK self-updater backed by GitHub Releases (`Hot6Mania/paipu-review`).
 * Fetches the full release list so multi-version upgrades can display every intermediate
 * version's changelog, and supports resilient resumable APK downloads for background updates.
 */
object SelfUpdater {
    private const val RELEASES_LIST_API =
        "https://api.github.com/repos/Hot6Mania/paipu-review/releases?per_page=100"

    private const val TRUSTED_DOWNLOAD_PREFIX =
        "https://github.com/Hot6Mania/paipu-review/releases/download/"

    private val ANDROID_TAG_REGEX = Regex("""^v([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9})$""")
    private const val MAX_APK = 150L * 1024 * 1024
    private const val MAX_OTA_ZIP = 32L * 1024 * 1024
    data class VerifiedApk(val file: File, val size: Long, val digest: String)
    internal data class Asset(val size: Long, val sha256: String)

    private fun readMetadata(conn: HttpURLConnection): String {
        if (conn.responseCode != 200) throw IOException("릴리스 조회 실패")
        return conn.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
            val text = StringBuilder()
            val buf = CharArray(8192)
            while (true) {
                val n = reader.read(buf)
                if (n < 0) break
                if (text.length + n > 8 * 1024 * 1024) throw IOException("릴리스 정보 크기 초과")
                text.append(buf, 0, n)
            }
            text.toString()
        }
    }

    private fun expectedAsset(apkUrl: String, version: String): Asset {
        val endpoint = "https://api.github.com/repos/Hot6Mania/paipu-review/releases/tags/v$version"
        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 10000
            readTimeout = 15000
            setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
        }
        try {
            val rel = JSONObject(readMetadata(conn))
            require(rel.getString("tag_name") == "v$version" && !rel.getBoolean("draft") && !rel.getBoolean("prerelease"))
            val list = rel.getJSONArray("assets")
            val asset = (0 until list.length()).map { list.getJSONObject(it) }.single {
                it.getString("name") == "paipu-review-v$version.apk" && it.getString("state") == "uploaded" &&
                    it.getString("browser_download_url") == apkUrl
            }
            val digest = asset.getString("digest")
            val size = asset.getLong("size")
            require(Regex("sha256:[0-9a-fA-F]{64}").matches(digest) && size in 1..MAX_APK)
            return Asset(size, digest.removePrefix("sha256:").lowercase())
        } finally {
            conn.disconnect()
        }
    }

    internal fun expectedOtaAsset(otaUrl: String, version: String): Asset {
        val expectedName = "paipu-review-web-v$version-n${BuildConfig.NATIVE_REV}.zip"
        val endpoint = "https://api.github.com/repos/Hot6Mania/paipu-review/releases/tags/v$version"
        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = false
            connectTimeout = 10000
            readTimeout = 15000
            setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
        }
        try {
            val rel = JSONObject(readMetadata(conn))
            require(rel.getString("tag_name") == "v$version" && !rel.getBoolean("draft") && !rel.getBoolean("prerelease"))
            val list = rel.getJSONArray("assets")
            val asset = (0 until list.length()).map { list.getJSONObject(it) }.single {
                it.getString("name") == expectedName && it.getString("state") == "uploaded" &&
                    it.getString("browser_download_url") == otaUrl
            }
            val digest = asset.getString("digest")
            val size = asset.getLong("size")
            require(Regex("sha256:[0-9a-fA-F]{64}").matches(digest) && size in 1..MAX_OTA_ZIP)
            return Asset(size, digest.removePrefix("sha256:").lowercase())
        } finally {
            conn.disconnect()
        }
    }

    internal fun verifyFile(file: File, size: Long, digest: String): Boolean =
        size in 1..MAX_APK && NativeInput.matchesFile(file, size, digest)

    data class ReleaseEntry(
        val version: String,
        val notes: String,
        val publishedAt: String,
    )

    data class UpdateInfo(
        val currentVersion: String,
        val latestVersion: String,
        val hasUpdate: Boolean,
        val apkUrl: String,
        val releaseNotes: String,
        val releases: List<ReleaseEntry> = emptyList(),
        val updateKind: String = "apk", // "ota" (zero-prompt web bundle) | "apk" (full native installer)
        val otaUrl: String = "",
    )

    private fun parseSemver(raw: String): List<Int> {
        val clean = raw.trim().removePrefix("v").removePrefix("V").split("-", "+")[0]
        return clean.split(".").map { it.toIntOrNull() ?: 0 }
    }

    internal fun compareSemver(aStr: String, bStr: String): Int {
        val a = parseSemver(aStr)
        val b = parseSemver(bStr)
        val n = maxOf(a.size, b.size)
        for (i in 0 until n) {
            val av = a.getOrElse(i) { 0 }
            val bv = b.getOrElse(i) { 0 }
            if (av != bv) return av - bv
        }
        return 0
    }

    internal fun isNewer(latest: String, current: String): Boolean =
        compareSemver(latest, current) > 0

    fun checkLatest(ctx: Context? = null): UpdateInfo {
        val current = if (ctx != null) WebBundleManager.effectiveVersion(ctx) else BuildConfig.VERSION_NAME
        val nativeRev = BuildConfig.NATIVE_REV
        val canUseOta = nativeRev.isNotEmpty() && nativeRev != "dev"
        val conn = (URL(RELEASES_LIST_API).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = false
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "paipu-review-android/$current")
        }
        try {
            val body = readMetadata(conn)
            val arr = JSONArray(body)

            var bestVersion = ""
            var bestApkUrl = ""
            var bestOtaUrl = ""
            var bestNotes = ""
            val collectedByVersion = LinkedHashMap<String, ReleaseEntry>()

            for (i in 0 until arr.length()) {
                val rel = arr.optJSONObject(i) ?: continue
                if (rel.optBoolean("draft", false) || rel.optBoolean("prerelease", false)) {
                    continue
                }
                val tag = rel.optString("tag_name", "").trim()
                val match = ANDROID_TAG_REGEX.matchEntire(tag) ?: continue
                val version = match.groupValues[1]
                val notes = rel.optString("body", "")
                val publishedAt = rel.optString("published_at", "")

                var apkUrl = ""
                var otaUrl = ""
                val expectedOtaName = "paipu-review-web-v$version-n$nativeRev.zip"
                val assets = rel.optJSONArray("assets")
                if (assets != null) {
                    for (j in 0 until assets.length()) {
                        val asset = assets.optJSONObject(j) ?: continue
                        val name = asset.optString("name", "")
                        val state = asset.optString("state", "")
                        val size = asset.optLong("size")
                        val digest = asset.optString("digest")
                        val dlUrl = asset.optString("browser_download_url", "")
                        if (state != "uploaded" || !Regex("sha256:[0-9a-fA-F]{64}").matches(digest)) continue
                        if (name == "paipu-review-v$version.apk" && size in 1..MAX_APK &&
                            isTrustedApkUrl(dlUrl, version)) {
                            apkUrl = dlUrl
                        } else if (canUseOta && name == expectedOtaName && size in 1..MAX_OTA_ZIP &&
                            (ctx == null || !WebBundleManager.isVersionBlacklisted(ctx, version)) &&
                            dlUrl == "${TRUSTED_DOWNLOAD_PREFIX}v$version/$expectedOtaName") {
                            otaUrl = dlUrl
                        }
                    }
                }

                if ((apkUrl.isNotEmpty() || otaUrl.isNotEmpty()) && (bestVersion.isEmpty() || isNewer(version, bestVersion))) {
                    bestVersion = version
                    bestApkUrl = apkUrl
                    bestOtaUrl = otaUrl
                    bestNotes = notes
                }

                if (isNewer(version, current)) {
                    val prev = collectedByVersion[version]
                    if (prev == null || (prev.notes.isBlank() && notes.isNotBlank())) {
                        collectedByVersion[version] = ReleaseEntry(version, notes, publishedAt)
                    }
                }
            }

            if (bestVersion.isEmpty() || !isNewer(bestVersion, current)) {
                return UpdateInfo(current, if (bestVersion.isNotEmpty()) bestVersion else current, false, "", "", emptyList())
            }

            val relevantReleases = collectedByVersion.values
                .filter { compareSemver(it.version, bestVersion) <= 0 }
                .sortedWith { a, b -> compareSemver(b.version, a.version) }

            val kind = if (bestOtaUrl.isNotEmpty()) "ota" else "apk"
            return UpdateInfo(
                currentVersion = current,
                latestVersion = bestVersion,
                hasUpdate = true,
                apkUrl = bestApkUrl,
                releaseNotes = bestNotes,
                releases = relevantReleases,
                updateKind = kind,
                otaUrl = bestOtaUrl,
            )
        } finally {
            conn.disconnect()
        }
    }

    fun isTrustedApkUrl(apkUrl: String, version: String): Boolean =
        ANDROID_TAG_REGEX.matches("v$version") && isNewer(version, BuildConfig.VERSION_NAME) &&
            apkUrl == "${TRUSTED_DOWNLOAD_PREFIX}v$version/paipu-review-v$version.apk"

    fun isTrustedOtaUrl(ctx: Context, otaUrl: String, version: String): Boolean {
        val nativeRev = BuildConfig.NATIVE_REV
        if (nativeRev.isEmpty() || nativeRev == "dev") return false
        val expectedName = "paipu-review-web-v$version-n$nativeRev.zip"
        return ANDROID_TAG_REGEX.matches("v$version") &&
            isNewer(version, WebBundleManager.effectiveVersion(ctx)) &&
            otaUrl == "${TRUSTED_DOWNLOAD_PREFIX}v$version/$expectedName"
    }

    fun trustedDownload(url: URL): Boolean =
        url.protocol == "https" && url.userInfo == null && url.port in setOf(-1, 443) && url.ref == null &&
            url.host.lowercase() in setOf("github.com", "release-assets.githubusercontent.com",
                "objects.githubusercontent.com", "github-releases.githubusercontent.com")

    fun apkFileForVersion(ctx: Context, version: String): File {
        val updatesDir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val safeVer = version.replace(Regex("[^0-9A-Za-z._-]"), "_")
        return File(updatesDir, "paipu-review-$safeVer.apk")
    }

    fun downloadApk(
        ctx: Context,
        apkUrl: String,
        version: String,
        onProgress: (Int) -> Unit,
    ): VerifiedApk {
        if (!isTrustedApkUrl(apkUrl, version)) {
            throw SecurityException("공식 GitHub Releases APK URL만 설치할 수 있습니다.")
        }
        val expected = expectedAsset(apkUrl, version)
        val apkFile = apkFileForVersion(ctx, version)
        val updatesDir = apkFile.parentFile ?: File(ctx.cacheDir, "updates").apply { mkdirs() }
        val partFile = File(updatesDir, "${apkFile.name}.part")
        if (partFile.exists()) {
            partFile.delete()
        }

        var lastError: Throwable? = null
        var lastPct = -1

        for (attempt in 0 until 2) {
            var conn: HttpURLConnection? = null
            try {
                val resumeOffset = if (attempt > 0 && partFile.exists()) partFile.length() else 0L
                var currentUrl = apkUrl.trim()
                var redirects = 0
                while (true) {
                    val u = URL(currentUrl)
                    if (!trustedDownload(u)) {
                        throw SecurityException("허용되지 않은 다운로드 호스트입니다: ${u.host}")
                    }
                    val c = (u.openConnection() as HttpURLConnection).apply {
                        instanceFollowRedirects = false
                        connectTimeout = 20_000
                        readTimeout = 60_000
                        setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
                        if (resumeOffset > 0L) {
                            setRequestProperty("Range", "bytes=$resumeOffset-")
                        }
                    }
                    conn = c
                    val code = c.responseCode
                    if (code in 300..399) {
                        val loc = c.getHeaderField("Location")
                            ?: throw IllegalStateException("리다이렉트 위치 없음")
                        c.disconnect()
                        if (++redirects > 5) throw IllegalStateException("리다이렉트 횟수 초과")
                        currentUrl = URL(u, loc).toString()
                        continue
                    }
                    if (code != 200 && code != HttpURLConnection.HTTP_PARTIAL) {
                        throw IllegalStateException("APK 다운로드 실패 (HTTP $code)")
                    }

                    val appendMode = code == HttpURLConnection.HTTP_PARTIAL && resumeOffset > 0L
                    var downloaded = if (appendMode) resumeOffset else 0L
                    val contentLen = c.contentLengthLong
                    val total = expected.size
                    if (code == HttpURLConnection.HTTP_PARTIAL &&
                        (!appendMode || c.getHeaderField("Content-Range") != "bytes $resumeOffset-${total - 1}/$total")) {
                        throw SecurityException("APK 이어받기 범위 오류")
                    }
                    if (downloaded > total || (contentLen >= 0 && contentLen != total - downloaded)) {
                        throw SecurityException("APK 길이 오류")
                    }

                    c.inputStream.use { input ->
                        FileOutputStream(partFile, appendMode).use { output ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                if (n > total - downloaded) throw SecurityException("APK 크기 초과")
                                output.write(buf, 0, n)
                                downloaded += n
                                if (total > 0L) {
                                    val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 99)
                                    if (pct != lastPct) {
                                        lastPct = pct
                                        onProgress(pct)
                                    }
                                }
                            }
                            output.flush()
                        }
                    }

                    if (total > 0L && downloaded < total) {
                        throw IOException("APK 다운로드가 중간에 끊겼습니다 ($downloaded/$total)")
                    }
                    break
                }

                if (!verifyFile(partFile, expected.size, expected.sha256)) {
                    throw SecurityException("APK 크기 또는 SHA-256 불일치")
                }
                // Clean older cached APKs and atomically finalize the downloaded file
                updatesDir.listFiles()?.forEach { f ->
                    if (f.name.endsWith(".apk") && f.name != apkFile.name) {
                        f.delete()
                    }
                }
                if (apkFile.exists()) {
                    apkFile.delete()
                }
                if (!partFile.renameTo(apkFile)) {
                    throw IOException("APK 저장 실패")
                }
                if (lastPct < 100) {
                    onProgress(100)
                }
                return VerifiedApk(apkFile, expected.size, expected.sha256)
            } catch (t: Throwable) {
                lastError = t
                if (t is SecurityException || attempt == 1) {
                    partFile.delete()
                    throw t
                }
            } finally {
                conn?.disconnect()
            }
        }
        throw lastError ?: IllegalStateException("APK 다운로드 실패")
    }

    fun buildInstallIntent(ctx: Context, apkFile: File): Intent {
        require(apkFile.isFile && apkFile.length() in 1..MAX_APK &&
            apkFile.canonicalFile.parentFile == File(ctx.cacheDir, "updates").canonicalFile &&
            apkFile.name.endsWith(".apk"))
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
    }

    private const val UPDATER_PREFS = "paipu_self_updater_prefs"
    private const val KEY_PENDING_COMPLETE = "pending_update_complete_ts"
    private const val KEY_ANNOUNCED_VERSION_CODE = "announced_version_code"
    private const val PENDING_COMPLETE_TTL_MS = 10L * 60L * 1000L

    fun markVersionObserved(ctx: Context) {
        try {
            ctx.applicationContext
                .getSharedPreferences(UPDATER_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_ANNOUNCED_VERSION_CODE, BuildConfig.VERSION_CODE)
                .commit()
        } catch (_: Throwable) {
        }
    }

    fun tryClaimCompleteAnnouncement(ctx: Context): Boolean {
        return try {
            val prefs = ctx.applicationContext.getSharedPreferences(UPDATER_PREFS, Context.MODE_PRIVATE)
            if (prefs.getInt(KEY_ANNOUNCED_VERSION_CODE, -1) == BuildConfig.VERSION_CODE) {
                return false
            }
            prefs.edit().putInt(KEY_ANNOUNCED_VERSION_CODE, BuildConfig.VERSION_CODE).commit()
            true
        } catch (_: Throwable) {
            false
        }
    }

    fun markSelfUpdatePending(ctx: Context) {
        try {
            ctx.applicationContext
                .getSharedPreferences(UPDATER_PREFS, Context.MODE_PRIVATE)
                .edit()
                .putLong(KEY_PENDING_COMPLETE, System.currentTimeMillis())
                .commit()
        } catch (_: Throwable) {
        }
    }

    fun consumeSelfUpdatePending(ctx: Context): Boolean {
        return try {
            val prefs = ctx.applicationContext.getSharedPreferences(UPDATER_PREFS, Context.MODE_PRIVATE)
            val ts = prefs.getLong(KEY_PENDING_COMPLETE, 0L)
            if (ts <= 0L) return false
            prefs.edit().remove(KEY_PENDING_COMPLETE).commit()
            System.currentTimeMillis() - ts in 0L..PENDING_COMPLETE_TTL_MS
        } catch (_: Throwable) {
            false
        }
    }

    fun cleanupOldApks(ctx: Context) {
        try {
            val updatesDir = File(ctx.cacheDir, "updates")
            updatesDir.listFiles()?.forEach { f ->
                if (f.name.endsWith(".apk") || f.name.endsWith(".part")) {
                    try { f.delete() } catch (_: Throwable) {}
                }
            }
        } catch (_: Throwable) {
        }
    }

    @Volatile
    var activeInstallSessionId: Int = -1

    @Volatile
    var activeInstallAttempt: Int = 0

    @Volatile
    var activeInstallApkFile: File? = null

    @Volatile
    var activeInstallStartedMs: Long = 0L

    @Volatile
    var activeInstallUserAborted: Boolean = false

    fun clearActiveInstallTracking() {
        activeInstallSessionId = -1
        activeInstallAttempt = 0
        activeInstallApkFile = null
        activeInstallStartedMs = 0L
        activeInstallUserAborted = false
    }

    fun abandonAllMySessions(ctx: Context) {
        try {
            val installer = ctx.applicationContext.packageManager.packageInstaller
            for (info in installer.mySessions) {
                try {
                    installer.abandonSession(info.sessionId)
                } catch (_: Throwable) {
                }
            }
        } catch (_: Throwable) {
        }
    }

    /**
     * Stages the verified APK directly into Android's [PackageInstaller.Session] before
     * showing the system confirmation prompt. Returns the created sessionId (or -1 on error).
     */
    fun launchSessionInstaller(ctx: Context, apkFile: File, attempt: Int = 1): Int {
        require(apkFile.isFile && apkFile.length() in 1..MAX_APK &&
            apkFile.canonicalFile.parentFile == File(ctx.cacheDir, "updates").canonicalFile &&
            apkFile.name.endsWith(".apk"))
        val appCtx = ctx.applicationContext
        val installer = appCtx.packageManager.packageInstaller
        // Clean up any abandoned/wedged previous sessions so the OS installer queue is never stuck.
        abandonAllMySessions(appCtx)

        val apkLen = apkFile.length()
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(appCtx.packageName)
            setSize(apkLen)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setInstallReason(PackageManager.INSTALL_REASON_USER)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
            }
        }
        var sessionId = -1
        var session: PackageInstaller.Session? = null
        return try {
            sessionId = installer.createSession(params)
            session = installer.openSession(sessionId)
            FileInputStream(apkFile).use { input ->
                session.openWrite("base.apk", 0L, apkLen).use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        out.write(buf, 0, n)
                    }
                    session.fsync(out)
                }
            }
            val callbackIntent = Intent(appCtx, InstallResultReceiver::class.java).apply {
                action = "dev.paipureview.app.INSTALL_RESULT"
                putExtra("paipu_install_attempt", attempt)
                putExtra("paipu_install_session_id", sessionId)
            }
            val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getBroadcast(appCtx, sessionId, callbackIntent, piFlags)
            activeInstallSessionId = sessionId
            activeInstallAttempt = attempt
            activeInstallApkFile = apkFile
            activeInstallStartedMs = System.currentTimeMillis()
            activeInstallUserAborted = false
            markSelfUpdatePending(appCtx)
            session.commit(pendingIntent.intentSender)
            session.close()
            session = null
            sessionId
        } catch (_: Throwable) {
            try {
                session?.abandon()
            } catch (_: Throwable) {
            }
            try {
                session?.close()
            } catch (_: Throwable) {
            }
            if (sessionId >= 0) {
                try {
                    installer.abandonSession(sessionId)
                } catch (_: Throwable) {
                }
            }
            clearActiveInstallTracking()
            -1
        }
    }

    fun launchInstaller(ctx: Context, apkFile: File) {
        ctx.startActivity(buildInstallIntent(ctx, apkFile))
    }

    fun releasesToJsonArray(releases: List<ReleaseEntry>): JSONArray {
        val arr = JSONArray()
        for (rel in releases) {
            arr.put(
                JSONObject()
                    .put("version", rel.version)
                    .put("notes", rel.notes)
                    .put("publishedAt", rel.publishedAt),
            )
        }
        return arr
    }
}
