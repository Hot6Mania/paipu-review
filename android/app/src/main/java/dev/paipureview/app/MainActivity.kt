package dev.paipureview.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewAssetLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    @Volatile
    private var pageLoaded = false
    @Volatile
    private var pendingAuthPayload: String? = null
    @Volatile
    private var bgTaskActive = false
    @Volatile
    private var isActivityVisible = true
    @Volatile
    private var activeUpdateCbId: String? = null
    private var lastImeVisible = false

    private val updateDownloadListener = object : UpdateDownloadService.Listener {
        override fun onProgress(version: String, pct: Int) {
            activeUpdateCbId?.let { cb ->
                emitJsProgress(cb, pct, 100, "업데이트 다운로드 중… $pct%")
            }
            emitUpdateStateToJs()
        }

        override fun onReady(version: String, apkFile: File) {
            val cb = activeUpdateCbId
            activeUpdateCbId = null
            val foreground = isActivityVisible
            if (cb != null) {
                emitJsProgress(cb, 100, 100, "다운로드 완료")
                emitJsCallback(
                    cb,
                    JSONObject().put("ok", true).put("launched", foreground),
                )
            }
            emitUpdateStateToJs()
            if (foreground) {
                runOnUiThread {
                    try {
                        UpdateDownloadService.pendingAutoInstall = false
                        UpdateDownloadService.clearDoneNotification(this@MainActivity)
                        SelfUpdater.launchInstaller(this@MainActivity, apkFile)
                    } catch (_: Throwable) {
                    }
                }
            } else {
                UpdateDownloadService.ensurePendingInstallNotified(applicationContext, version, apkFile)
            }
        }

        override fun onError(version: String, message: String) {
            val cb = activeUpdateCbId
            activeUpdateCbId = null
            if (cb != null) {
                emitJsCallback(cb, JSONObject().put("ok", false).put("error", message))
            }
            emitUpdateStateToJs()
        }
    }

    private val notifPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> }

    private fun ensureNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                runOnUiThread {
                    try {
                        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                    } catch (_: Throwable) {
                    }
                }
            }
        }
    }

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = fileUploadCallback
            fileUploadCallback = null
            if (cb == null) return@registerForActivityResult
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            cb.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this)
        setContentView(webView)
        applyImmersiveFullscreen()
        ViewCompat.setOnApplyWindowInsetsListener(webView) { v, insets ->
            val imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime())
            val imeBottom = if (imeVisible) {
                insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            } else {
                0
            }
            if (v.paddingBottom != imeBottom) {
                v.setPadding(0, 0, 0, imeBottom)
            }
            if (lastImeVisible && !imeVisible) {
                v.post { applyImmersiveFullscreen() }
            }
            lastImeVisible = imeVisible
            insets
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // Keep WebView renderer at IMPORTANT priority so Miai WebWorker continues
            // smoothly while the user switches to other apps during a background review.
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain("appassets.androidplatform.net")
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                safeBrowsingEnabled = true
            }
            cacheMode = WebSettings.LOAD_DEFAULT
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url
                if (url.host == "appassets.androidplatform.net") {
                    val path = url.path ?: "/"
                    if (path == "/api/model-proxy") {
                        return handleNativeModelProxy(url.getQueryParameter("id") ?: "")
                    }
                    // Serve SPA assets from assets/www/
                    val mapped = Uri.parse("https://appassets.androidplatform.net/www$path")
                    return assetLoader.shouldInterceptRequest(mapped)
                        ?: assetLoader.shouldInterceptRequest(
                            Uri.parse("https://appassets.androidplatform.net/www/index.html"),
                        )
                }
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val url = request.url
                if (url.scheme == "paipureview" && url.host == "auth") {
                    extractAuthPayload(url)?.let { deliverAuthPayload(it) }
                    return true
                }
                // Only allow the app's own AssetLoader origin inside the privileged WebView
                if (url.scheme == "https" && url.host == "appassets.androidplatform.net") {
                    return false
                }
                if (url.scheme == "https" || url.scheme == "http") {
                    launchExternalUrl(url)
                }
                // Block all other schemes (file://, content://, javascript:, intent://, etc.)
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                pageLoaded = true
                val pending = pendingAuthPayload
                if (!pending.isNullOrBlank()) {
                    dispatchAuthToJs(pending)
                }
                emitUpdateStateToJs()
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    filePickerLauncher.launch(intent)
                    true
                } catch (_: Throwable) {
                    fileUploadCallback = null
                    false
                }
            }
        }

        webView.addJavascriptInterface(PaipuBridge(), "PaipuAndroid")
        UpdateDownloadService.isAppForeground = true
        UpdateDownloadService.listener = updateDownloadListener
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
        handleIncomingIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        isActivityVisible = true
        UpdateDownloadService.isAppForeground = true
        UpdateDownloadService.listener = updateDownloadListener
        webView.resumeTimers()
        applyImmersiveFullscreen()
        val pendingApk = UpdateDownloadService.consumePendingInstall(this)
        if (pendingApk != null) {
            try {
                SelfUpdater.launchInstaller(this, pendingApk)
            } catch (_: Throwable) {
            }
        }
        if (pageLoaded) {
            emitUpdateStateToJs()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            applyImmersiveFullscreen()
        }
    }

    override fun onPause() {
        isActivityVisible = false
        UpdateDownloadService.isAppForeground = false
        super.onPause()
        if (bgTaskActive) {
            webView.resumeTimers()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onDestroy() {
        if (UpdateDownloadService.listener === updateDownloadListener) {
            UpdateDownloadService.listener = null
        }
        scope.cancel()
        ReviewForegroundService.stop(this)
        super.onDestroy()
    }

    private fun applyImmersiveFullscreen() {
        try {
            WindowCompat.setDecorFitsSystemWindows(window, false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val lp = window.attributes
                lp.layoutInDisplayCutoutMode =
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                    } else {
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                    }
                window.attributes = lp
            }
            val controller = WindowCompat.getInsetsController(window, window.decorView)
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } catch (_: Throwable) {
        }
    }

    private fun applyPlayFullscreen(enabled: Boolean) {
        runOnUiThread {
            applyImmersiveFullscreen()
            try {
                requestedOrientation = if (enabled) {
                    ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                } else {
                    ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                }
            } catch (_: Throwable) {
            }
        }
    }

    private fun extractAuthPayload(data: Uri?): String? {
        if (data == null || data.scheme != "paipureview" || data.host != "auth") return null
        val frag = data.encodedFragment?.trim().orEmpty()
        if (frag.isNotEmpty() && frag.length <= 2048) return frag
        val query = data.encodedQuery?.trim().orEmpty()
        if (query.isNotEmpty() && query.length <= 2048) return query
        return null
    }

    private fun dispatchAuthToJs(payload: String) {
        val js = """
            (function() {
              if (typeof window.__paipuOnNativeAuth === 'function') {
                window.__paipuOnNativeAuth(${JSONObject.quote(payload)});
                return 'ok';
              }
              return 'wait';
            })();
        """.trimIndent()
        webView.post {
            webView.evaluateJavascript(js) { res ->
                if (res != null && res.contains("ok")) {
                    if (pendingAuthPayload == payload) pendingAuthPayload = null
                }
            }
        }
    }

    private fun deliverAuthPayload(payload: String) {
        pendingAuthPayload = payload
        if (pageLoaded) {
            dispatchAuthToJs(payload)
        }
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent?.action == UpdateDownloadService.ACTION_INSTALL_UPDATE) {
            intent.action = null
            UpdateDownloadService.pendingAutoInstall = false
            UpdateDownloadService.clearDoneNotification(this)
            // Security: never trust EXTRA_APK_PATH from external callers of exported MainActivity.
            // Only install the verified in-memory APK file downloaded by UpdateDownloadService inside cacheDir/updates/.
            val updatesRoot = File(cacheDir, "updates").canonicalPath + File.separator
            val apkFile = UpdateDownloadService.getReadyApkFile()
                ?.takeIf {
                    try {
                        it.canonicalPath.startsWith(updatesRoot)
                    } catch (_: Throwable) {
                        false
                    }
                }
            if (apkFile != null) {
                runOnUiThread {
                    try {
                        SelfUpdater.launchInstaller(this, apkFile)
                    } catch (_: Throwable) {
                    }
                }
            }
            return
        }
        val payload = extractAuthPayload(intent?.data) ?: return
        deliverAuthPayload(payload)
    }

    private fun launchExternalUrl(uri: Uri) {
        runOnUiThread {
            try {
                val tabs = CustomTabsIntent.Builder().build()
                tabs.launchUrl(this@MainActivity, uri)
            } catch (_: Throwable) {
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (_: Throwable) {
                }
            }
        }
    }

    private fun emitJsCallback(callbackId: String, payload: JSONObject) {
        val js = "window.__paipuNativeResolve && window.__paipuNativeResolve(${JSONObject.quote(callbackId)}, ${JSONObject.quote(payload.toString())});"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun emitJsProgress(callbackId: String, completed: Int, total: Int, detail: String) {
        val obj = JSONObject()
            .put("completed", completed)
            .put("total", total)
            .put("detail", detail)
        val js = "window.__paipuNativeProgress && window.__paipuNativeProgress(${JSONObject.quote(callbackId)}, ${JSONObject.quote(obj.toString())});"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun emitJsChunk(callbackId: String, payloadJson: String) {
        val js = "window.__paipuNativeChunk && window.__paipuNativeChunk(${JSONObject.quote(callbackId)}, ${JSONObject.quote(payloadJson)});"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun emitUpdateStateToJs() {
        val stateJson = UpdateDownloadService.getStateJson()
        val js = "window.__paipuNativeUpdateState && window.__paipuNativeUpdateState(${JSONObject.quote(stateJson)});"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun handleNativeModelProxy(modelId: String): WebResourceResponse {
        val target = ALLOWED_MODEL_URLS[modelId]
            ?: return WebResourceResponse(
                "application/json",
                "utf-8",
                404,
                "Not Found",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream("""{"ok":false,"error":"Unknown model id"}""".toByteArray()),
            )
        return try {
            var currentUrl = target.first
            var conn: HttpURLConnection? = null
            for (hop in 0 until 6) {
                val u = URL(currentUrl)
                if (u.protocol != "https" || !SelfUpdater.isTrustedRedirectHost(u.host)) {
                    throw SecurityException("Untrusted model download host: ${u.host}")
                }
                val c = (u.openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 120_000
                    setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
                    setRequestProperty("Accept", "application/octet-stream,*/*")
                }
                val code = c.responseCode
                if (code in 300..399) {
                    val loc = c.getHeaderField("Location")
                    c.disconnect()
                    if (loc.isNullOrBlank()) throw IllegalStateException("Empty redirect location")
                    currentUrl = URL(u, loc).toString()
                    continue
                }
                conn = c
                break
            }
            val finalConn = conn ?: throw IllegalStateException("Too many redirects")
            val code = finalConn.responseCode
            if (code !in 200..299) {
                finalConn.disconnect()
                return WebResourceResponse(
                    "application/json",
                    "utf-8",
                    502,
                    "Bad Gateway",
                    mapOf("Cache-Control" to "no-store"),
                    ByteArrayInputStream("""{"ok":false,"error":"Upstream HTTP $code"}""".toByteArray()),
                )
            }
            val headers = mutableMapOf(
                "Content-Disposition" to """attachment; filename="${target.second}"""",
                "Cache-Control" to "public, max-age=86400",
                "Access-Control-Allow-Origin" to "https://appassets.androidplatform.net",
            )
            val len = finalConn.getHeaderField("Content-Length")
            if (!len.isNullOrBlank()) headers["Content-Length"] = len
            WebResourceResponse(
                "application/octet-stream",
                null,
                200,
                "OK",
                headers,
                finalConn.inputStream,
            )
        } catch (t: Throwable) {
            val msg = (t.message ?: "Download failed").replace("\"", "'")
            WebResourceResponse(
                "application/json",
                "utf-8",
                502,
                "Bad Gateway",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream("""{"ok":false,"error":"$msg"}""".toByteArray()),
            )
        }
    }

    private fun modelFile(modelId: String): File {
        val trimmed = modelId.trim()
        require(trimmed.isNotEmpty() && trimmed.length <= 128) { "Invalid modelId" }
        val safe = trimmed.replace(Regex("[^A-Za-z0-9._-]"), "_")
        require(safe.isNotEmpty() && !safe.startsWith(".") && !safe.contains("..")) { "Invalid modelId" }
        val dir = File(filesDir, "models").apply { mkdirs() }
        val file = File(dir, "$safe.bin")
        require(file.canonicalPath.startsWith(dir.canonicalPath + File.separator)) { "Invalid model path" }
        return file
    }

    inner class PaipuBridge {

        @JavascriptInterface
        fun getAppInfo(): String {
            return JSONObject()
                .put("versionName", BuildConfig.VERSION_NAME)
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("nativeEngine", NativeEngine.isLoaded)
                .put("mikiriNativeEngine", NativeEngine.isMikiriLoaded)
                .toString()
        }

        @JavascriptInterface
        fun openOAuth(authUrl: String) {
            if (authUrl.length > 4096 || authUrl.any { it.isISOControl() || it.isWhitespace() }) return
            val uri = try { Uri.parse(authUrl) } catch (_: Throwable) { return }
            if (uri.scheme != "https" || uri.host.isNullOrBlank()) return
            launchExternalUrl(uri)
        }

        @JavascriptInterface
        fun setPlayFullscreen(enabled: Boolean) {
            applyPlayFullscreen(enabled)
        }

        @JavascriptInterface
        fun consumePendingAuth(): String {
            val p = pendingAuthPayload ?: return ""
            pendingAuthPayload = null
            return p
        }

        @JavascriptInterface
        fun startBackgroundService(title: String, detail: String) {
            bgTaskActive = true
            ensureNotificationPermission()
            ReviewForegroundService.start(this@MainActivity, title, detail)
        }

        @JavascriptInterface
        fun updateBackgroundService(title: String, detail: String, progress: Int, max: Int) {
            ReviewForegroundService.update(this@MainActivity, title, detail, progress, max)
        }

        @JavascriptInterface
        fun stopBackgroundService() {
            bgTaskActive = false
            ReviewForegroundService.stop(this@MainActivity)
        }

        @JavascriptInterface
        fun notifyReviewComplete(title: String, detail: String) {
            bgTaskActive = false
            if (!isActivityVisible) {
                ReviewForegroundService.notifyComplete(this@MainActivity, title, detail)
            } else {
                ReviewForegroundService.stop(this@MainActivity)
            }
        }

        @JavascriptInterface
        fun hasNativeModel(modelId: String): Boolean {
            return try {
                val f = modelFile(modelId)
                f.exists() && f.length() > 64
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun hasNativeModelWithSize(modelId: String, expectedSize: Long): Boolean {
            return try {
                val f = modelFile(modelId)
                f.exists() && expectedSize > 64L && f.length() == expectedSize
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun writeModelChunk(modelId: String, base64Chunk: String, append: Boolean): Boolean {
            return try {
                if (base64Chunk.length > 24 * 1024 * 1024) return false
                val f = modelFile(modelId)
                val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
                FileOutputStream(f, append).use { it.write(bytes) }
                true
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun deleteNativeModel(modelId: String) {
            try {
                modelFile(modelId).delete()
            } catch (_: Throwable) {
            }
        }

        /**
         * Run full multi-round Prism or PxR review natively on ARM64 Rust JNI inside the Foreground Service.
         */
        @JavascriptInterface
        fun runNativeReview(callbackId: String, engine: String, modelId: String, modelJson: String, roundsJson: String) {
            scope.launch {
                val label = if (engine == "pxr") "PxR 7M" else "Epsilon-Prism"
                bgTaskActive = true
                ensureNotificationPermission()
                ReviewForegroundService.start(this@MainActivity, "$label 네이티브 복기 중", "모델 로드 중…")
                var handle = 0L
                try {
                    if (!NativeEngine.isLoaded) {
                        throw IllegalStateException("네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).absolutePath
                    handle = if (engine == "pxr") {
                        NativeEngine.nativePxrLoadPt(path)
                    } else {
                        NativeEngine.nativePrismLoad(modelJson, path)
                    }
                    if (handle == 0L) {
                        throw IllegalStateException("$label 모델 파일 로드 실패 ($path)")
                    }

                    val rounds = JSONArray(roundsJson)
                    val total = rounds.length()
                    val results = JSONArray()
                    for (i in 0 until total) {
                        val reqStr = rounds.getJSONObject(i).toString()
                        val msg = "$label 네이티브 · ${i + 1}/${total}국 분석 중…"
                        ReviewForegroundService.update(this@MainActivity, "$label AI 복기 중", msg, i, total)
                        emitJsProgress(callbackId, i, total, msg)

                        val raw = if (engine == "pxr") {
                            NativeEngine.nativePxrEvalRound(handle, reqStr)
                        } else {
                            NativeEngine.nativePrismEvalRound(handle, reqStr)
                        }
                        val parsed = JSONObject(raw)
                        if (!parsed.optBoolean("ok", false)) {
                            throw IllegalStateException(parsed.optString("error", "국 분석 실패"))
                        }
                        results.put(parsed.getJSONArray("data"))
                    }
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("rounds", results))
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", t.message ?: t.toString()),
                    )
                } finally {
                    if (handle != 0L) {
                        if (engine == "pxr") NativeEngine.nativePxrFree(handle)
                        else NativeEngine.nativePrismFree(handle)
                    }
                    bgTaskActive = false
                    ReviewForegroundService.stop(this@MainActivity)
                }
            }
        }

        /**
         * Run full multi-round Miai (Mikiri) review natively on ARM64 NEON / ARMv7 C++ JNI
         * with round-level frame batching and bounded multi-thread parallelism.
         */
        @JavascriptInterface
        fun runNativeMiaiReview(
            callbackId: String,
            modelId: String,
            bot: String,
            eastOnly: Boolean,
            topK: Int,
            seatsJson: String,
            roundsJson: String,
        ) {
            scope.launch {
                val label = "Miai $bot"
                bgTaskActive = true
                ensureNotificationPermission()
                ReviewForegroundService.start(this@MainActivity, "$label 네이티브 복기 중", "모델 로드 중…")
                var handle = 0L
                try {
                    if (!NativeEngine.isMikiriLoaded) {
                        throw IllegalStateException("Miai 네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).absolutePath
                    handle = NativeEngine.nativeMikiriLoad(path)
                    if (handle == 0L) {
                        try { modelFile(modelId).delete() } catch (_: Throwable) {}
                        throw IllegalStateException("$label 모델 파일 로드 실패 ($path)")
                    }

                    val seatsArr = JSONArray(seatsJson)
                    val seats = IntArray(seatsArr.length()) { seatsArr.getInt(it) }
                    val roundsArr = JSONArray(roundsJson)
                    val roundEventStrs = Array(roundsArr.length()) { roundsArr.getJSONArray(it).toString() }

                    data class Task(val roundIdx: Int, val seat: Int)
                    val tasks = ArrayList<Task>(roundEventStrs.size * seats.size)
                    for (rIdx in roundEventStrs.indices) {
                        for (seat in seats) {
                            tasks.add(Task(rIdx, seat))
                        }
                    }

                    val total = tasks.size.coerceAtLeast(1)
                    val cores = Runtime.getRuntime().availableProcessors()
                    val threads = minOf(4, maxOf(2, cores / 2), total)
                    val doneCounter = AtomicInteger(0)

                    val initMsg = "$label · NEON ${threads}T · 0/$total 분석 시작…"
                    ReviewForegroundService.update(this@MainActivity, "$label AI 복기 중", initMsg, 0, total)
                    emitJsProgress(callbackId, 0, total, initMsg)

                    val pool = Executors.newFixedThreadPool(threads)
                    try {
                        val futures = tasks.map { task ->
                            pool.submit(Callable {
                                val raw = NativeEngine.nativeMikiriEvalRoundBatch(
                                    handle,
                                    task.seat,
                                    eastOnly,
                                    bot,
                                    topK,
                                    true,
                                    true,
                                    roundEventStrs[task.roundIdx],
                                )
                                val parsed = JSONObject(raw)
                                if (!parsed.optBoolean("ok", false)) {
                                    throw IllegalStateException(parsed.optString("error", "Miai 국 분석 실패"))
                                }
                                val chunk = JSONObject()
                                    .put("roundIdx", task.roundIdx)
                                    .put("seat", task.seat)
                                    .put("steps", parsed.getJSONArray("data"))
                                emitJsChunk(callbackId, chunk.toString())

                                val done = doneCounter.incrementAndGet()
                                val msg = "$label · NEON ${threads}T · $done/$total 완료"
                                ReviewForegroundService.update(
                                    this@MainActivity,
                                    "$label AI 복기 중",
                                    msg,
                                    done,
                                    total,
                                )
                                emitJsProgress(callbackId, done, total, msg)
                            })
                        }
                        for (f in futures) {
                            f.get()
                        }
                    } finally {
                        pool.shutdownNow()
                    }

                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", true).put("threads", threads),
                    )
                } catch (t: Throwable) {
                    val cause = t.cause ?: t
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", cause.message ?: cause.toString()),
                    )
                } finally {
                    if (handle != 0L) {
                        NativeEngine.nativeMikiriFree(handle)
                    }
                    bgTaskActive = false
                    ReviewForegroundService.stop(this@MainActivity)
                }
            }
        }

        @JavascriptInterface
        fun runNativeMiaiWhatIf(
            callbackId: String,
            modelId: String,
            seat: Int,
            eastOnly: Boolean,
            bot: String,
            topK: Int,
            eventsJson: String,
        ) {
            scope.launch {
                var handle = 0L
                try {
                    if (!NativeEngine.isMikiriLoaded) {
                        throw IllegalStateException("Miai 네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).absolutePath
                    handle = NativeEngine.nativeMikiriLoad(path)
                    if (handle == 0L) {
                        throw IllegalStateException("Miai 모델 파일 로드 실패 ($path)")
                    }
                    val raw = NativeEngine.nativeMikiriEvalWhatIf(
                        handle,
                        seat,
                        eastOnly,
                        bot,
                        topK,
                        true,
                        eventsJson,
                    )
                    val parsed = JSONObject(raw)
                    if (!parsed.optBoolean("ok", false)) {
                        throw IllegalStateException(parsed.optString("error", "Miai What-If 실패"))
                    }
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", true).put("step", parsed.getJSONObject("data")),
                    )
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", t.message ?: t.toString()),
                    )
                } finally {
                    if (handle != 0L) {
                        NativeEngine.nativeMikiriFree(handle)
                    }
                }
            }
        }

        @JavascriptInterface
        fun checkForUpdate(callbackId: String) {
            scope.launch {
                try {
                    val info = SelfUpdater.checkLatest()
                    emitJsCallback(
                        callbackId,
                        JSONObject()
                            .put("ok", true)
                            .put("currentVersion", info.currentVersion)
                            .put("latestVersion", info.latestVersion)
                            .put("hasUpdate", info.hasUpdate)
                            .put("apkUrl", info.apkUrl)
                            .put("releaseNotes", info.releaseNotes)
                            .put("releases", SelfUpdater.releasesToJsonArray(info.releases)),
                    )
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", t.message ?: t.toString()),
                    )
                }
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(callbackId: String, apkUrl: String, version: String) {
            try {
                if (!SelfUpdater.isTrustedApkUrl(apkUrl)) {
                    throw SecurityException("허용되지 않은 업데이트 URL입니다.")
                }
                ensureNotificationPermission()
                val readyFile = if (
                    UpdateDownloadService.state == UpdateDownloadService.State.READY &&
                    UpdateDownloadService.activeVersion == version
                ) {
                    UpdateDownloadService.getReadyApkFile()
                } else {
                    null
                }
                if (readyFile != null) {
                    UpdateDownloadService.pendingAutoInstall = false
                    UpdateDownloadService.clearDoneNotification(this@MainActivity)
                    emitJsProgress(callbackId, 100, 100, "다운로드 완료")
                    runOnUiThread {
                        try {
                            SelfUpdater.launchInstaller(this@MainActivity, readyFile)
                        } catch (_: Throwable) {
                        }
                    }
                    emitJsCallback(callbackId, JSONObject().put("ok", true).put("launched", true))
                    emitUpdateStateToJs()
                    return
                }
                activeUpdateCbId = callbackId
                UpdateDownloadService.start(this@MainActivity, apkUrl, version)
                if (
                    UpdateDownloadService.state == UpdateDownloadService.State.DOWNLOADING &&
                    UpdateDownloadService.activeVersion == version &&
                    UpdateDownloadService.activeProgress > 0
                ) {
                    emitJsProgress(
                        callbackId,
                        UpdateDownloadService.activeProgress,
                        100,
                        "업데이트 다운로드 중… ${UpdateDownloadService.activeProgress}%",
                    )
                }
            } catch (t: Throwable) {
                activeUpdateCbId = null
                emitJsCallback(
                    callbackId,
                    JSONObject().put("ok", false).put("error", t.message ?: t.toString()),
                )
            }
        }

        @JavascriptInterface
        fun getUpdateDownloadState(): String {
            return UpdateDownloadService.getStateJson()
        }

        @JavascriptInterface
        fun launchPendingUpdateInstall(): Boolean {
            val readyFile = UpdateDownloadService.getReadyApkFile() ?: return false
            UpdateDownloadService.pendingAutoInstall = false
            UpdateDownloadService.clearDoneNotification(this@MainActivity)
            runOnUiThread {
                try {
                    SelfUpdater.launchInstaller(this@MainActivity, readyFile)
                } catch (_: Throwable) {
                }
            }
            return true
        }
    }

    companion object {
        private val ALLOWED_MODEL_URLS: Map<String, Pair<String, String>> = mapOf(
            "prism-4p-v760" to (
                "https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-v760/epsilon-prism-v760.zip" to
                    "epsilon-prism-v760.zip"
            ),
            "prism-3p-u3-v413" to (
                "https://github.com/KoutaChan/Epsilon/releases/download/epsilon-prism-3p-u3-v413/epsilon-prism-3p-u3-v413.zip" to
                    "epsilon-prism-3p-u3-v413.zip"
            ),
            "miai-4p-2613" to (
                "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-2613.safetensors" to
                    "riichi-4p-2613.safetensors"
            ),
            "miai-4p-h-2613" to (
                "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-4p-H-2613.safetensors" to
                    "riichi-4p-H-2613.safetensors"
            ),
            "miai-3p-2613" to (
                "https://github.com/nanomena/mikiri/releases/download/v2613/riichi-3p-2613.safetensors" to
                    "riichi-3p-2613.safetensors"
            ),
            "pxr-4p-7m-v1.2" to (
                "https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.2.pt" to
                    "pxr_7M_v1.2.pt"
            ),
        )
    }
}
