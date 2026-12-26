package dev.paipureview.app

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class NativeInputTest {
    @Test fun onlyMainRoutesServeIndex() {
        assertEquals("/index.html", NativeInput.assetPath("/viewer", true))
        assertEquals("/index.html", NativeInput.assetPath("/", true))
        assertEquals("/assets/main.js", NativeInput.assetPath("/assets/main.js", false))
        assertNull(NativeInput.assetPath("/unknown", true))
        assertNull(NativeInput.assetPath("/index.html", false))
        assertNull(NativeInput.assetPath("/portal//ai.js", false))
    }

    @Test fun modelLimitsAndCallbacks() {
        assertTrue(NativeInput.validCallback("miai_wi_24"))
        assertTrue(NativeInput.validId("pxr-4p-7m-v1.2"))
        assertFalse(NativeInput.validId("file name"))
        assertTrue(NativeInput.validBot("H", 64))
        assertFalse(NativeInput.validBot("H", 65))
        assertTrue(NativeInput.canWrite(NativeInput.MAX_MODEL - 1, 1))
        assertFalse(NativeInput.canWrite(NativeInput.MAX_MODEL - 1, 2))
        assertTrue(NativeInput.jsonFits("""[{"note":"[quoted]"}]"""))
        assertFalse(NativeInput.jsonFits("[", 3))
    }

    @Test fun callbacksAcceptOneOutcome() {
        assertNotNull(NativeInput.authPayload("auth_code=sample&auth_provider=discord"))
        assertNull(NativeInput.authPayload("auth_code=sample&auth_code=another"))
        assertNull(NativeInput.authPayload("auth_token=sample"))
        assertNotNull(NativeInput.authPayload("auth_linked=github"))
        val qs = "auth_code=sample&auth_provider=discord"
        assertEquals(qs, NativeInput.authPayloadFromParts(qs, qs))
        assertEquals(qs, NativeInput.authPayloadFromParts(qs, null))
        assertEquals(qs, NativeInput.authPayloadFromParts(null, qs))
        assertNull(NativeInput.authPayloadFromParts("auth_code=a", "auth_code=b"))
        assertNull(NativeInput.authPayloadFromParts("auth_linked=github", "auth_code=a"))
        assertNull(NativeInput.authPayloadFromParts(null, null))
    }

    @Test fun boundedModelStreamDisconnects() {
        var disconnected = false
        val stream = ModelStream(ByteArrayInputStream(byteArrayOf(1, 2, 3)), 2) { disconnected = true }
        assertEquals(1, stream.read())
        assertThrows(IOException::class.java) { stream.read(ByteArray(2)) }
        assertTrue(disconnected)
    }

    @Test fun verifiesNativeMirrorBySizeAndBytes() {
        val file = File.createTempFile("mirror", ".bin")
        try {
            file.writeBytes(ByteArray(128) { 17 })
            val hash = MessageDigest.getInstance("SHA-256").digest(file.readBytes())
                .joinToString("") { "%02x".format(it) }
            assertTrue(NativeInput.matchesFile(file, 128L, hash))
            file.writeBytes(ByteArray(128) { 18 })
            assertFalse(NativeInput.matchesFile(file, 128L, hash))
        } finally {
            file.delete()
        }
    }

    @Test fun verifiesLocalDownloadBytes() {
        val file = File.createTempFile("fixture", ".bin")
        try {
            file.writeText("fixture")
            val digest = MessageDigest.getInstance("SHA-256").digest(file.readBytes())
                .joinToString("") { "%02x".format(it) }
            assertTrue(SelfUpdater.verifyFile(file, file.length(), digest))
            assertFalse(SelfUpdater.verifyFile(file, file.length() + 1, digest))
            assertFalse(SelfUpdater.verifyFile(file, file.length(), "0".repeat(64)))
        } finally {
            file.delete()
        }
    }

    @Test fun waitForSynchronousWorkerBeforeRelease() = runBlocking {
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val completed = AtomicBoolean(false)
        var sawFailure = false
        try {
            runModelTasks(listOf(1, 2), 2) { id ->
                if (id == 1) {
                    started.countDown()
                    check(finish.await(5, TimeUnit.SECONDS))
                    Thread.sleep(30)
                    completed.set(true)
                } else {
                    check(started.await(5, TimeUnit.SECONDS))
                    finish.countDown()
                    error("worker stopped")
                }
            }
        } catch (error: IllegalStateException) {
            sawFailure = error.message == "worker stopped"
        } finally {
            assertTrue(completed.get())
        }
        assertTrue(sawFailure)
    }
    @Test
    fun individualRequestLimitsAndWorkerCount() {
        assertFalse(NativeInput.jsonFits("\"한글\"", 7))
        assertTrue(NativeInput.jsonFits("\"한글\"", 8))
        assertEquals(1, NativeInput.threadCount(16, 8, true))
        assertEquals(1, NativeInput.threadCount(1, 8, false))
        assertEquals(4, NativeInput.threadCount(16, 16, false))
    }
}
