package dev.paipureview.app

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Store-free Android APK self-updater backed by GitHub Releases (`Hot6Mania/paipu-review`).
 */
object SelfUpdater {
    private const val RELEASES_API =
        "https://api.github.com/repos/Hot6Mania/paipu-review/releases/latest"

    data class UpdateInfo(
        val currentVersion: String,
        val latestVersion: String,
        val hasUpdate: Boolean,
        val apkUrl: String,
        val releaseNotes: String,
    )

    private fun parseSemver(raw: String): List<Int> {
        val clean = raw.trim().removePrefix("v").removePrefix("V").split("-", "+")[0]
        return clean.split(".").map { it.toIntOrNull() ?: 0 }
    }

    private fun isNewer(latest: String, current: String): Boolean {
        val a = parseSemver(latest)
        val b = parseSemver(current)
        val n = maxOf(a.size, b.size)
        for (i in 0 until n) {
            val av = a.getOrElse(i) { 0 }
            val bv = b.getOrElse(i) { 0 }
            if (av != bv) return av > bv
        }
        return false
    }

    fun checkLatest(): UpdateInfo {
        val current = BuildConfig.VERSION_NAME
        val conn = (URL(RELEASES_API).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Accept", "application/vnd.github+json")
            setRequestProperty("User-Agent", "paipu-review-android/$current")
        }
        try {
            if (conn.responseCode !in 200..299) {
                return UpdateInfo(current, current, false, "", "")
            }
            val body = conn.inputStream.bufferedReader().use { it.readText() }
            val json = JSONObject(body)
            val tag = json.optString("tag_name", current)
            val notes = json.optString("body", "")
            val assets = json.optJSONArray("assets")
            var apkUrl = ""
            if (assets != null) {
                for (i in 0 until assets.length()) {
                    val asset = assets.optJSONObject(i) ?: continue
                    val name = asset.optString("name", "")
                    if (name.endsWith(".apk", ignoreCase = true)) {
                        apkUrl = asset.optString("browser_download_url", "")
                        break
                    }
                }
            }
            val newer = apkUrl.isNotEmpty() && isNewer(tag, current)
            return UpdateInfo(current, tag.removePrefix("v"), newer, apkUrl, notes)
        } finally {
            conn.disconnect()
        }
    }

    fun downloadAndInstall(ctx: Context, apkUrl: String, version: String, onProgress: (Int) -> Unit) {
        val updatesDir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        val apkFile = File(updatesDir, "paipu-review-${version.replace(Regex("[^0-9A-Za-z._-]"), "_")}.apk")
        val conn = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 15_000
            readTimeout = 30_000
            setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
        }
        try {
            if (conn.responseCode !in 200..299) {
                throw IllegalStateException("APK 다운로드 실패 (HTTP ${conn.responseCode})")
            }
            val total = conn.contentLengthLong.coerceAtLeast(1L)
            var downloaded = 0L
            var lastPct = -1
            conn.inputStream.use { input ->
                FileOutputStream(apkFile).use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        downloaded += n
                        val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 100)
                        if (pct != lastPct) {
                            lastPct = pct
                            onProgress(pct)
                        }
                    }
                }
            }
        } finally {
            conn.disconnect()
        }

        val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", apkFile)
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
    }
}
