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
    data class VerifiedApk(val file: File, val size: Long, val digest: String)
    private data class Asset(val size: Long, val sha256: String)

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
    )

    private fun parseSemver(raw: String): List<Int> {
        val clean = raw.trim().removePrefix("v").removePrefix("V").split("-", "+")[0]
        return clean.split(".").map { it.toIntOrNull() ?: 0 }
    }

    private fun compareSemver(aStr: String, bStr: String): Int {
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

    private fun isNewer(latest: String, current: String): Boolean =
        compareSemver(latest, current) > 0

    fun checkLatest(): UpdateInfo {
        val current = BuildConfig.VERSION_NAME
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
                val assets = rel.optJSONArray("assets")
                if (assets != null) {
                    for (j in 0 until assets.length()) {
                        val asset = assets.optJSONObject(j) ?: continue
                        val name = asset.optString("name", "")
                        if (name == "paipu-review-v$version.apk" && asset.optString("state") == "uploaded" &&
                            asset.optLong("size") in 1..MAX_APK && Regex("sha256:[0-9a-fA-F]{64}").matches(asset.optString("digest")) &&
                            isTrustedApkUrl(asset.optString("browser_download_url", ""), version)) {
                            apkUrl = asset.optString("browser_download_url", "")
                            break
                        }
                    }
                }

                if (apkUrl.isNotEmpty() && (bestVersion.isEmpty() || isNewer(version, bestVersion))) {
                    bestVersion = version
                    bestApkUrl = apkUrl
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

            return UpdateInfo(
                currentVersion = current,
                latestVersion = bestVersion,
                hasUpdate = true,
                apkUrl = bestApkUrl,
                releaseNotes = bestNotes,
                releases = relevantReleases,
            )
        } finally {
            conn.disconnect()
        }
    }

    fun isTrustedApkUrl(apkUrl: String, version: String): Boolean =
        ANDROID_TAG_REGEX.matches("v$version") && isNewer(version, BuildConfig.VERSION_NAME) &&
            apkUrl == "${TRUSTED_DOWNLOAD_PREFIX}v$version/paipu-review-v$version.apk"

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

    /**
     * Stages the verified APK directly into Android's [PackageInstaller.Session] before
     * showing the system confirmation prompt. This avoids FileProvider IPC stalls and
     * "Installing..." hangs when self-updating over a running WebView/ForegroundService app.
     */
    fun launchSessionInstaller(ctx: Context, apkFile: File): Boolean {
        require(apkFile.isFile && apkFile.length() in 1..MAX_APK &&
            apkFile.canonicalFile.parentFile == File(ctx.cacheDir, "updates").canonicalFile &&
            apkFile.name.endsWith(".apk"))
        val appCtx = ctx.applicationContext
        val installer = appCtx.packageManager.packageInstaller
        // Clean up any abandoned previous sessions so the OS installer queue is never stuck.
        try {
            for (info in installer.mySessions) {
                try {
                    installer.abandonSession(info.sessionId)
                } catch (_: Throwable) {
                }
            }
        } catch (_: Throwable) {
        }

        val apkLen = apkFile.length()
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(appCtx.packageName)
            setSize(apkLen)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setInstallReason(PackageManager.INSTALL_REASON_USER)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Always request explicit user confirmation (never unauthorized USER_ACTION_NOT_REQUIRED,
                // which wedges Samsung One UI / OEM PackageInstaller dialogs on self-updates).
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
            }
            val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }
            val pendingIntent = PendingIntent.getBroadcast(appCtx, sessionId, callbackIntent, piFlags)
            session.commit(pendingIntent.intentSender)
            session.close()
            session = null
            true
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
            false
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
