package dev.paipureview.app

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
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

    private val ANDROID_TAG_REGEX =
        Regex("^[vV](\\d+(?:\\.\\d+){1,2}(?:[-+].*)?)$")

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
            connectTimeout = 10_000
            readTimeout = 15_000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "paipu-review-android/$current")
        }
        try {
            if (conn.responseCode !in 200..299) {
                return UpdateInfo(current, current, false, "", "", emptyList())
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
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
                        if (name.endsWith(".apk", ignoreCase = true)) {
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

    fun isTrustedApkUrl(apkUrl: String): Boolean {
        val trimmed = apkUrl.trim()
        if (!trimmed.startsWith(TRUSTED_DOWNLOAD_PREFIX)) return false
        if (trimmed.contains("..") || trimmed.contains("@") || trimmed.contains("\\") ||
            trimmed.any { it.isISOControl() || it.isWhitespace() }
        ) {
            return false
        }
        return try {
            val u = URL(trimmed)
            u.protocol == "https" &&
                u.host.equals("github.com", ignoreCase = true) &&
                u.path.startsWith("/Hot6Mania/paipu-review/releases/download/") &&
                u.path.endsWith(".apk", ignoreCase = true)
        } catch (_: Throwable) {
            false
        }
    }

    fun isTrustedRedirectHost(host: String): Boolean {
        val h = host.lowercase()
        return h == "github.com" || h == "githubusercontent.com" || h.endsWith(".githubusercontent.com")
    }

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
    ): File {
        if (!isTrustedApkUrl(apkUrl)) {
            throw SecurityException("공식 GitHub Releases APK URL만 설치할 수 있습니다.")
        }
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
                    if (u.protocol != "https" || !isTrustedRedirectHost(u.host)) {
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
                    if (code !in 200..299) {
                        throw IllegalStateException("APK 다운로드 실패 (HTTP $code)")
                    }

                    val appendMode = code == HttpURLConnection.HTTP_PARTIAL && resumeOffset > 0L
                    var downloaded = if (appendMode) resumeOffset else 0L
                    val contentLen = c.contentLengthLong
                    val total = when {
                        contentLen <= 0L -> -1L
                        appendMode -> resumeOffset + contentLen
                        else -> contentLen
                    }

                    c.inputStream.use { input ->
                        FileOutputStream(partFile, appendMode).use { output ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                output.write(buf, 0, n)
                                downloaded += n
                                if (total > 0L) {
                                    val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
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
                    partFile.copyTo(apkFile, overwrite = true)
                    partFile.delete()
                }
                if (lastPct < 100) {
                    onProgress(100)
                }
                return apkFile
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
        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    fun launchInstaller(ctx: Context, apkFile: File) {
        ctx.startActivity(buildInstallIntent(ctx, apkFile))
    }

    fun downloadAndInstall(ctx: Context, apkUrl: String, version: String, onProgress: (Int) -> Unit) {
        val apkFile = downloadApk(ctx, apkUrl, version, onProgress)
        launchInstaller(ctx, apkFile)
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
