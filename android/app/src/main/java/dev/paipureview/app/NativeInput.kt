package dev.paipureview.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import java.io.File
import java.io.FilterInputStream
import java.security.MessageDigest
import java.io.IOException
import java.io.InputStream
import java.net.URLDecoder

internal object NativeInput {
    const val HOST = "appassets.androidplatform.net"
    const val MAX_MODEL = 256L * 1024 * 1024
    const val MAX_CHUNK = 384 * 1024
    const val MAX_JNI_JSON = 4 * 1024 * 1024
    const val MAX_REVIEW = 15 * 1024 * 1024
    private val modelId = Regex("[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}")
    private val callback = Regex("(?:rev|miai|miai_wi|upd|inst)_[0-9]{1,16}")
    private val filePath = Regex("/[A-Za-z0-9_./-]+")
    private val routes = setOf("", "/index.html", "/review", "/library", "/analytics", "/blunders",
        "/quiz", "/play", "/models", "/account", "/viewer")

    fun validCallback(id: String) = callback.matches(id)
    fun validId(id: String) = modelId.matches(id) && !id.contains("..")
    fun validBot(bot: String, k: Int) = bot in setOf("A", "B", "C", "H") && k in 1..64
    fun fits(text: String, max: Int) = text.length in 1..max && text.toByteArray().size <= max
    fun jsonFits(text: String, max: Int = MAX_REVIEW): Boolean {
        if (!fits(text, max)) return false
        var quoted = false
        var escaped = false
        var depth = 0
        for (ch in text) {
            if (escaped) { escaped = false; continue }
            when {
                quoted && ch == '\\' -> escaped = true
                ch == '"' -> quoted = !quoted
                !quoted && (ch == '[' || ch == '{') -> if (++depth > 32) return false
                !quoted && (ch == ']' || ch == '}') -> if (--depth < 0) return false
            }
        }
        return !quoted && depth == 0
    }

    fun threadCount(total: Int, cores: Int, lowRam: Boolean): Int =
        if (lowRam) 1 else minOf(4, maxOf(1, cores / 2), total.coerceAtLeast(1))

    fun canWrite(before: Long, bytes: Int) = bytes in 1..MAX_CHUNK && before in 0L..(MAX_MODEL - bytes)

    // Accept only the unescaped ASCII paths emitted by Vite. Never decode a path twice.
    fun assetPath(path: String, mainFrame: Boolean): String? {
        if (path.length > 1024 || !path.startsWith('/') || path.contains("//")) return null
        if (mainFrame) return if (path.removeSuffix("/") in routes) "/index.html" else null
        if (!filePath.matches(path) || path.endsWith('/') || path.endsWith(".html", ignoreCase = true) ||
            path.split('/').any { it == "." || it == ".." }) return null
        return path
    }

    fun matchesFile(file: File, size: Long, digest: String): Boolean {
        if (!file.isFile || size !in 1..MAX_MODEL || digest.length != 64 || file.length() != size) return false
        val sha = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buf = ByteArray(65536)
            var total = 0L
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                total += n
                if (total > size) return false
                sha.update(buf, 0, n)
            }
            if (total != size) return false
        }
        return sha.digest().joinToString("") { "%02x".format(it) } == digest
    }

    fun authPayloadFromParts(fragment: String?, query: String?): String? {
        val raw = when {
            fragment != null && query != null -> if (fragment == query) fragment else return null
            fragment != null -> fragment
            query != null -> query
            else -> return null
        }
        return authPayload(raw)
    }

    fun authPayload(raw: String): String? {
        if (raw.length !in 1..2048 || raw.any { it.isWhitespace() || it.isISOControl() }) return null
        val seen = mutableSetOf<String>()
        var outcomes = 0
        for (pair in raw.split('&')) {
            val key = pair.substringBefore('=')
            if (!seen.add(key)) return null
            val value = try {
                URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8")
            } catch (_: IllegalArgumentException) { return null }
            if (value.isEmpty() || value.any { it.isISOControl() }) return null
            when (key) {
                "auth_code" -> {
                    if (!Regex("[A-Za-z0-9._~+/-]{1,1024}={0,2}").matches(value)) return null
                    outcomes++
                }
                "auth_linked", "auth_provider" -> {
                    if (value != "discord" && value != "github") return null
                    if (key == "auth_linked") outcomes++
                }
                "auth_error" -> { if (value.length > 1024) return null; outcomes++ }
                else -> return null
            }
        }
        return raw.takeIf { outcomes == 1 }
    }
}

// coroutineScope cannot return until even non-cancellable synchronous JNI calls have finished.
internal suspend fun <T> runModelTasks(tasks: List<T>, threads: Int, run: suspend (T) -> Unit) =
    coroutineScope {
        val dispatcher = Dispatchers.Default.limitedParallelism(threads)
        tasks.map { task -> async(dispatcher) { run(task) } }.awaitAll()
        Unit
    }

internal class ModelStream(
    input: InputStream, private val limit: Long, private val disconnect: () -> Unit,
) : FilterInputStream(input) {
    private var total = 0L
    private fun count(n: Int) {
        if (n > 0) total += n
        if (total > limit) {
            close()
            throw IOException("Model size limit exceeded")
        }
    }
    override fun read(): Int = super.read().also { if (it >= 0) count(1) }
    override fun read(buffer: ByteArray, off: Int, len: Int): Int =
        super.read(buffer, off, len).also { count(it) }
    override fun skip(n: Long) = 0L
    override fun close() {
        try { super.close() } finally { disconnect() }
    }
}
