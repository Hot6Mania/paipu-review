package dev.paipureview.app

import android.Manifest
import android.app.ActivityManager
import android.annotation.SuppressLint
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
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
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.currentCoroutineContext
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    @Volatile
    private var pageLoaded = false
    @Volatile
    private var pendingAuthPayload: String? = null
    @Volatile
    private var pendingBubblePaipuUrl: String? = null
    @Volatile
    private var bgTaskActive = false
    @Volatile
    private var isActivityVisible = true
    @Volatile
    private var activeUpdateCbId: String? = null
    private var lastImeVisible = false
    private var lastBackPressMs = 0L
    private val checkingInstall = AtomicBoolean()

    private fun installCrashRecorder() {
        val prev = Thread.getDefaultUncaughtExceptionHandler()
        if (prev?.javaClass?.name?.contains("PaipuCrashRecorder") == true) return
        val crashFile = File(filesDir, "last_crash.txt")
        Thread.setDefaultUncaughtExceptionHandler(object : Thread.UncaughtExceptionHandler {
            override fun uncaughtException(t: Thread, e: Throwable) {
                try {
                    val sw = java.io.StringWriter()
                    e.printStackTrace(java.io.PrintWriter(sw))
                    val text = "v${BuildConfig.VERSION_NAME} (${Build.VERSION.SDK_INT}) thread=${t.name}\n$sw"
                    crashFile.writeText(text.take(8192))
                } catch (_: Throwable) {
                }
                prev?.uncaughtException(t, e)
            }
        })
    }

    private fun requestInstall(file: File?, callbackId: String? = null, attempt: Int = 1) {
        fun fail() {
            val msg = "설치 화면을 열지 못했습니다. 다시 시도해 주세요."
            if (callbackId != null) {
                emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", msg))
            } else if (isActivityVisible) {
                runOnUiThread {
                    android.widget.Toast.makeText(this, msg, android.widget.Toast.LENGTH_SHORT).show()
                }
            }
        }
        if (file == null || !checkingInstall.compareAndSet(false, true)) {
            fail()
            return
        }
        cancelInstallStallWatchdog()
        scope.launch {
            val checked = UpdateDownloadService.verifyReadyFile(file)
            if (!checked || UpdateDownloadService.getReadyApkFile() != file || isFinishing || isDestroyed) {
                runOnUiThread {
                    checkingInstall.set(false)
                    fail()
                    if (!isDestroyed) emitUpdateStateToJs()
                }
                return@launch
            }
            if (!isActivityVisible && attempt == 1) {
                runOnUiThread {
                    try {
                        UpdateDownloadService.ensurePendingInstallNotified(
                            applicationContext,
                            UpdateDownloadService.activeVersion,
                            file,
                        )
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", false)) }
                    } finally {
                        checkingInstall.set(false)
                        if (!isDestroyed) emitUpdateStateToJs()
                    }
                }
                return@launch
            }
            // Check Android 8+ "Install unknown apps" permission explicitly so the installer never stalls.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !packageManager.canRequestPackageInstalls()) {
                runOnUiThread {
                    try {
                        UpdateDownloadService.pendingAutoInstall = true
                        android.widget.Toast.makeText(
                            this@MainActivity,
                            "「알 수 없는 앱 설치」 권한을 허용한 뒤 돌아오면 바로 설치됩니다.",
                            android.widget.Toast.LENGTH_LONG,
                        ).show()
                        val permIntent = Intent(
                            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:$packageName"),
                        )
                        startActivity(permIntent)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", false)) }
                    } catch (_: Throwable) {
                        fail()
                    } finally {
                        checkingInstall.set(false)
                        if (!isDestroyed) emitUpdateStateToJs()
                    }
                }
                return@launch
            }

            // Release any running foreground services and waive WebView renderer priority before handing off
            // to PackageInstaller so self-updating never contends with active services.
            ReviewForegroundService.stop(applicationContext)
            FloatingBubbleService.stop(applicationContext, byUser = false)
            try {
                stopService(Intent(applicationContext, UpdateDownloadService::class.java))
            } catch (_: Throwable) {
            }
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_WAIVED, true)
                    }
                } catch (_: Throwable) {
                }
            }

            // Stage APK into official PackageInstaller.Session off the main thread.
            val stagedSessionId = SelfUpdater.launchSessionInstaller(this@MainActivity, file, attempt)
            runOnUiThread {
                try {
                    if (isFinishing || isDestroyed) {
                        fail()
                    } else if (stagedSessionId >= 0) {
                        UpdateDownloadService.pendingAutoInstall = false
                        UpdateDownloadService.clearDoneNotification(this@MainActivity)
                        scheduleInstallStallWatchdog(stagedSessionId, file, attempt)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", true)) }
                    } else {
                        SelfUpdater.markSelfUpdatePending(applicationContext)
                        SelfUpdater.launchInstaller(this@MainActivity, file)
                        UpdateDownloadService.pendingAutoInstall = false
                        UpdateDownloadService.clearDoneNotification(this@MainActivity)
                        callbackId?.let { emitJsCallback(it, JSONObject().put("ok", true).put("launched", true)) }
                    }
                } catch (_: Throwable) {
                    fail()
                } finally {
                    checkingInstall.set(false)
                    if (!isDestroyed) emitUpdateStateToJs()
                }
            }
        }
    }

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
            if (cb != null) emitJsProgress(cb, 100, 100, "다운로드 완료")
            if (isActivityVisible) {
                requestInstall(apkFile, cb)
            } else {
                UpdateDownloadService.ensurePendingInstallNotified(applicationContext, version, apkFile)
                if (cb != null) emitJsCallback(cb, JSONObject().put("ok", true).put("launched", false))
            }
            emitUpdateStateToJs()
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
        installCrashRecorder()
        val rolledBack = if (BuildConfig.ENABLE_SELF_UPDATE) {
            WebBundleManager.prepareOnStartup(applicationContext)
        } else {
            false
        }
        if (rolledBack) {
            try {
                android.widget.Toast.makeText(
                    applicationContext,
                    "업데이트 복구: 이전 안정 버전으로 되돌렸습니다.",
                    android.widget.Toast.LENGTH_LONG,
                ).show()
            } catch (_: Throwable) {
            }
        }

        setupWebView()
        if (rolledBack) {
            try {
                webView.clearCache(true)
            } catch (_: Throwable) {
            }
        }
        UpdateDownloadService.isAppForeground = true
        UpdateDownloadService.listener = updateDownloadListener
        FloatingBubbleService.onEnqueuePaipu = { url ->
            deliverBubblePaipuUrl(url)
        }
        FloatingBubbleService.onClosedByUser = {
            emitBubbleClosedToJs()
        }
        scheduleOtaBootWatchdogIfNeeded()
        webView.loadUrl("https://appassets.androidplatform.net/index.html")
        handleIncomingIntent(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (pageLoaded && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                    webView.evaluateJavascript(
                        "(function(){return typeof window.__paipuOnAndroidBack==='function'?window.__paipuOnAndroidBack():'none';})();",
                    ) { raw ->
                        val res = raw.orEmpty().trim('"')
                        when (res) {
                            "handled" -> Unit
                            "root" -> handleDoubleBackExit()
                            else -> {
                                if (webView.canGoBack()) webView.goBack()
                                else handleDoubleBackExit()
                            }
                        }
                    }
                } else if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    handleDoubleBackExit()
                }
            }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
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
            .setDomain(NativeInput.HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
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

        fun blocked() = WebResourceResponse(
            "text/plain", "utf-8", 404, "Not Found", mapOf("Cache-Control" to "no-store"),
            ByteArrayInputStream(ByteArray(0)),
        )
        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                pageLoaded = false
                super.onPageStarted(view, url, favicon)
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // Recover gracefully if Android kills the WebView renderer (e.g. memory pressure)
                // instead of terminating the entire app process abruptly.
                pageLoaded = false
                if (isFinishing || isDestroyed) return true
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    try {
                        (view.parent as? ViewGroup)?.removeView(view)
                        view.removeJavascriptInterface("PaipuAndroid")
                        view.destroy()
                    } catch (_: Throwable) {
                    }
                    try {
                        setupWebView()
                        webView.loadUrl("https://appassets.androidplatform.net/index.html")
                    } catch (_: Throwable) {
                    }
                }
                return true
            }

            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                val url = request.url
                if (!request.isForMainFrame && (url.scheme == "blob" || url.scheme == "data")) {
                    return super.shouldInterceptRequest(view, request)
                }
                if (!internalOrigin(url)) {
                    if (request.isForMainFrame || url.host == NativeInput.HOST) return blocked()
                    return super.shouldInterceptRequest(view, request)
                }
                if (request.method != "GET") return blocked()
                val path = url.encodedPath ?: return blocked()
                if (path == "/api/model-proxy" && !request.isForMainFrame) {
                    val id = url.getQueryParameters("id").singleOrNull() ?: return blocked()
                    return handleNativeModelProxy(id)
                }
                val asset = NativeInput.assetPath(path, request.isForMainFrame) ?: return blocked()
                val otaFile = if (BuildConfig.ENABLE_SELF_UPDATE) {
                    WebBundleManager.resolveActiveFile(this@MainActivity, asset)
                } else {
                    null
                }
                val response = if (otaFile != null) {
                    try {
                        WebResourceResponse(
                            WebBundleManager.mimeTypeForAsset(asset),
                            "utf-8",
                            java.io.FileInputStream(otaFile),
                        )
                    } catch (_: Throwable) {
                        null
                    }
                } else {
                    null
                } ?: run {
                    val mapped = Uri.Builder().scheme("https").authority(NativeInput.HOST)
                        .path("/www$asset").build()
                    assetLoader.shouldInterceptRequest(mapped)
                } ?: return blocked()
                if (response.data == null) return blocked()
                val headers = response.responseHeaders.orEmpty().toMutableMap()
                headers["X-Content-Type-Options"] = "nosniff"
                // Always bypass HTTP cache for local flash-backed assets (especially unhashed /portal/*
                // and index.html) so OTA swaps never mix old cached JS/CSS with a newly activated bundle.
                headers["Cache-Control"] = "no-store"
                if (asset.endsWith(".mjs") || asset.endsWith(".js")) response.mimeType = "text/javascript"
                if (asset.endsWith(".wasm")) response.mimeType = "application/wasm"
                if (request.isForMainFrame) {
                    headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; " +
                        "script-src-attr 'none'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; " +
                        "font-src 'self' data: https://cdn.jsdelivr.net; worker-src 'self' blob:; connect-src 'self' https:; " +
                        "img-src 'self' data: blob: https://cdn.discordapp.com https://media.discordapp.net https://avatars.githubusercontent.com https://github.com; " +
                        "object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'"
                }
                response.responseHeaders = headers
                return response
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                val url = request.url
                if (!request.isForMainFrame) return true
                if (url.scheme == "paipureview" && url.host == "auth") {
                    extractAuthPayload(url)?.let { deliverAuthPayload(it) }
                    return true
                }
                // Only allow the app's own AssetLoader origin inside the privileged WebView
                if (internalOrigin(url)) return NativeInput.assetPath(url.encodedPath.orEmpty(), true) == null
                if (url.host == NativeInput.HOST) return true
                if (url.scheme == "https" || url.scheme == "http") {
                    launchExternalUrl(url)
                }
                // Block all other schemes (file://, content://, javascript:, intent://, etc.)
                return true
            }

            override fun onPageFinished(view: WebView, url: String?) {
                super.onPageFinished(view, url)
                val uri = url?.let(Uri::parse) ?: return
                if (!internalOrigin(uri) || NativeInput.assetPath(uri.encodedPath.orEmpty(), true) == null) return
                pageLoaded = true
                val pending = pendingAuthPayload
                if (!pending.isNullOrBlank()) {
                    dispatchAuthToJs(pending)
                }
                val pendingBubble = pendingBubblePaipuUrl
                if (!pendingBubble.isNullOrBlank()) {
                    dispatchBubblePaipuToJs(pendingBubble)
                }
                emitUpdateStateToJs()
                if (hasWindowFocus()) {
                    webView.postDelayed({
                        if (hasWindowFocus() && pageLoaded && !isDestroyed) {
                            emitWindowFocusToJs()
                        }
                    }, 180)
                }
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
    }

    private fun handleDoubleBackExit() {
        val now = System.currentTimeMillis()
        if (now - lastBackPressMs <= 2000L) {
            if (bgTaskActive || FloatingBubbleService.isRunning) {
                moveTaskToBack(true)
            } else {
                finish()
            }
        } else {
            lastBackPressMs = now
            android.widget.Toast.makeText(
                this,
                "한 번 더 뒤로가면 앱이 종료됩니다.",
                android.widget.Toast.LENGTH_SHORT,
            ).show()
        }
    }

    override fun onResume() {
        super.onResume()
        activeInstance = WeakReference(this)
        isActivityVisible = true
        isForegroundActivityActive = true
        SelfUpdater.markVersionObserved(applicationContext)
        InstallResultReceiver.clearCompleteNotification(this)
        UpdateDownloadService.isAppForeground = true
        UpdateDownloadService.listener = updateDownloadListener
        webView.resumeTimers()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
            } catch (_: Throwable) {
            }
        }
        applyImmersiveFullscreen()
        val pendingApk = UpdateDownloadService.consumePendingInstall(this)
        if (pendingApk != null) {
            requestInstall(pendingApk)
        } else {
            maybeRecoverStalledInstallOnResume()
        }
        if (pageLoaded) {
            emitUpdateStateToJs()
            webView.postDelayed({
                if (isActivityVisible && hasWindowFocus() && pageLoaded && !isDestroyed) {
                    emitWindowFocusToJs()
                }
            }, 250)
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            applyImmersiveFullscreen()
            // Android 10+ allows ClipboardManager access once the activity window has focus.
            webView.postDelayed({
                if (hasWindowFocus() && pageLoaded && !isDestroyed) {
                    emitWindowFocusToJs()
                }
            }, 180)
        }
    }

    override fun onPause() {
        isActivityVisible = false
        isForegroundActivityActive = false
        UpdateDownloadService.isAppForeground = false
        super.onPause()
        if (bgTaskActive || FloatingBubbleService.isRunning) {
            webView.resumeTimers()
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    override fun onDestroy() {
        if (activeInstance?.get() === this) {
            activeInstance = null
        }
        if (UpdateDownloadService.listener === updateDownloadListener) {
            UpdateDownloadService.listener = null
        }
        FloatingBubbleService.onEnqueuePaipu = null
        FloatingBubbleService.onClosedByUser = null
        FloatingBubbleService.stop(this)
        cancelOtaBootWatchdog()
        cancelInstallStallWatchdog()
        scope.cancel()
        pageLoaded = false
        pendingAuthPayload = null
        pendingBubblePaipuUrl = null
        webView.removeJavascriptInterface("PaipuAndroid")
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

    private fun internalOrigin(uri: Uri) =
        uri.scheme == "https" && uri.encodedAuthority == NativeInput.HOST

    private fun extractAuthPayload(data: Uri?): String? {
        if (data == null || data.scheme != "paipureview" || data.encodedAuthority != "auth" ||
            data.encodedPath.orEmpty() !in listOf("", "/") || data.toString().length > 2048) return null
        return NativeInput.authPayloadFromParts(data.encodedFragment, data.encodedQuery)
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
            if (!pageLoaded || !internalOrigin(Uri.parse(webView.url.orEmpty()))) return@post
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
            if (apkFile != null) requestInstall(apkFile)
            return
        }
        if (intent?.action == FloatingBubbleService.ACTION_ENQUEUE_PAIPU) {
            val rawUrl = intent.getStringExtra(FloatingBubbleService.EXTRA_PAIPU_URL).orEmpty()
            intent.action = null
            if (FloatingBubbleService.detectPaipuLink(rawUrl) != null) {
                deliverBubblePaipuUrl(rawUrl)
            }
            return
        }
        if (intent?.action != Intent.ACTION_VIEW) return
        val payload = extractAuthPayload(intent.data) ?: return
        intent.data = null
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
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitJsProgress(callbackId: String, completed: Int, total: Int, detail: String) {
        val obj = JSONObject()
            .put("completed", completed)
            .put("total", total)
            .put("detail", detail)
        val js = "window.__paipuNativeProgress && window.__paipuNativeProgress(${JSONObject.quote(callbackId)}, ${JSONObject.quote(obj.toString())});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitJsChunk(callbackId: String, payloadJson: String) {
        val js = "window.__paipuNativeChunk && window.__paipuNativeChunk(${JSONObject.quote(callbackId)}, ${JSONObject.quote(payloadJson)});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitUpdateStateToJs() {
        val stateJson = WebBundleManager.getOtaStateJson() ?: UpdateDownloadService.getStateJson()
        val js = "window.__paipuNativeUpdateState && window.__paipuNativeUpdateState(${JSONObject.quote(stateJson)});"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun emitWindowFocusToJs() {
        val js = "window.__paipuOnNativeFocus && window.__paipuOnNativeFocus();"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun dispatchBubblePaipuToJs(url: String) {
        val js = """
            (function() {
              if (typeof window.__paipuOnBubblePaipu === 'function') {
                window.__paipuOnBubblePaipu(${JSONObject.quote(url)});
                return 'ok';
              }
              return 'wait';
            })();
        """.trimIndent()
        webView.post {
            if (isDestroyed || isFinishing || !pageLoaded || !internalOrigin(Uri.parse(webView.url.orEmpty()))) return@post
            webView.resumeTimers()
            webView.evaluateJavascript(js) { res ->
                if (res != null && res.contains("ok")) {
                    if (pendingBubblePaipuUrl == url) pendingBubblePaipuUrl = null
                }
            }
        }
    }

    private fun deliverBubblePaipuUrl(url: String) {
        pendingBubblePaipuUrl = url
        if (pageLoaded) {
            dispatchBubblePaipuToJs(url)
        }
    }

    private fun emitBubbleClosedToJs() {
        val js = "window.__paipuOnBubbleClosed && window.__paipuOnBubbleClosed();"
        webView.post {
            if (!isDestroyed && !isFinishing && internalOrigin(Uri.parse(webView.url.orEmpty()))) {
                webView.evaluateJavascript(js, null)
            }
        }
    }

    private fun readNativeClipboardTextOnMainThread(): String {
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return ""
            if (!cm.hasPrimaryClip()) return ""
            val desc = cm.primaryClipDescription
            if (desc != null &&
                !desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) &&
                !desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML) &&
                !desc.hasMimeType("text/*")
            ) {
                return ""
            }
            val clip = cm.primaryClip ?: return ""
            if (clip.itemCount <= 0) return ""
            val item = clip.getItemAt(0) ?: return ""
            val text = item.text?.toString()
                ?: if (item.uri == null && item.intent == null) item.coerceToText(this)?.toString().orEmpty() else ""
            if (text.length > 4096) "" else text
        } catch (_: Throwable) {
            ""
        }
    }

    private fun readNativeClipboardText(): String {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return readNativeClipboardTextOnMainThread()
        }
        var result = ""
        val latch = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
            try {
                if (!isDestroyed) {
                    result = readNativeClipboardTextOnMainThread()
                }
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(400, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        return result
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
        var conn: HttpURLConnection? = null
        return try {
            var currentUrl = target.first
            for (hop in 0 until 6) {
                val u = URL(currentUrl)
                val modelHostAllowed =
                    SelfUpdater.trustedDownload(u) ||
                        (u.protocol == "https" && u.userInfo == null && u.port in setOf(-1, 443) &&
                            u.ref == null && u.host.equals("raw.githubusercontent.com", ignoreCase = true))
                if (!modelHostAllowed) {
                    throw SecurityException("Untrusted model download host: ${u.host}")
                }
                val c = (u.openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = false
                    connectTimeout = 20_000
                    readTimeout = 120_000
                    setRequestProperty("User-Agent", "paipu-review-android/${BuildConfig.VERSION_NAME}")
                    setRequestProperty("Accept", "application/octet-stream,*/*")
                }
                conn = c
                val code = c.responseCode
                if (code in 300..399) {
                    val loc = c.getHeaderField("Location")
                    c.disconnect()
                    if (loc.isNullOrBlank()) throw IllegalStateException("Empty redirect location")
                    currentUrl = URL(u, loc).toString()
                    continue
                }
                break
            }
            val finalConn = conn ?: throw IllegalStateException("Too many redirects")
            val code = finalConn.responseCode
            if (code != 200 || finalConn.contentLengthLong > NativeInput.MAX_MODEL) {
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
                ModelStream(finalConn.inputStream, NativeInput.MAX_MODEL) { finalConn.disconnect() },
            )
        } catch (t: Throwable) {
            conn?.disconnect()
            WebResourceResponse(
                "application/json",
                "utf-8",
                502,
                "Bad Gateway",
                mapOf("Cache-Control" to "no-store"),
                ByteArrayInputStream("""{"ok":false,"error":"Model download failed"}""".toByteArray()),
            )
        }
    }

    private fun modelFile(modelId: String): File {
        require(NativeInput.validId(modelId)) { "Invalid modelId" }
        val safe = modelId
        val dir = File(filesDir, "models").apply { mkdirs() }
        val file = File(dir, "$safe.bin")
        require(file.canonicalPath.startsWith(dir.canonicalPath + File.separator)) { "Invalid model path" }
        return file
    }

    inner class PaipuBridge {

        @JavascriptInterface
        fun getAppInfo(): String {
            return JSONObject()
                .put(
                    "versionName",
                    if (BuildConfig.ENABLE_SELF_UPDATE) {
                        WebBundleManager.effectiveVersion(applicationContext)
                    } else {
                        BuildConfig.VERSION_NAME
                    },
                )
                .put("baseVersionName", BuildConfig.VERSION_NAME)
                .put("versionCode", BuildConfig.VERSION_CODE)
                .put("nativeRev", BuildConfig.NATIVE_REV)
                .put("otaActive", BuildConfig.ENABLE_SELF_UPDATE && WebBundleManager.isOtaActive(applicationContext))
                .put("storeBuild", !BuildConfig.ENABLE_SELF_UPDATE)
                .put("selfUpdateEnabled", BuildConfig.ENABLE_SELF_UPDATE)
                .put("nativeEngine", NativeEngine.isLoaded)
                .put("mikiriNativeEngine", NativeEngine.isMikiriLoaded)
                .toString()
        }

        @JavascriptInterface
        fun openOAuth(authUrl: String) {
            if (authUrl.length > 4096 || authUrl.any { it.isISOControl() || it.isWhitespace() }) return
            val uri = try { Uri.parse(authUrl) } catch (_: Throwable) { return }
            if (uri.scheme != "https" || uri.host.isNullOrBlank() || uri.encodedUserInfo != null ||
                uri.fragment != null || authUrl.contains('\\')) return
            launchExternalUrl(uri)
        }

        @JavascriptInterface
        fun setPlayFullscreen(enabled: Boolean) {
            applyPlayFullscreen(enabled)
        }

        @JavascriptInterface
        fun readClipboardText(): String {
            return readNativeClipboardText()
        }

        @JavascriptInterface
        fun saveDownloadFile(filename: String, content: String): String {
            return try {
                val rawName = filename.trim().ifEmpty { "paipu-${System.currentTimeMillis()}.jsonl" }
                val safeName = rawName
                    .replace(Regex("[^A-Za-z0-9._-]"), "_")
                    .trimStart('.')
                    .take(120)
                    .ifEmpty { "paipu-${System.currentTimeMillis()}.jsonl" }
                val bytes = content.toByteArray(Charsets.UTF_8)
                if (bytes.size > 16 * 1024 * 1024) {
                    return JSONObject()
                        .put("ok", false)
                        .put("error", "파일 크기가 너무 큽니다 (최대 16MB)")
                        .toString()
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val mime = if (safeName.endsWith(".json", true)) "application/json" else "application/x-ndjson"
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, mime)
                        put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/paipu-review")
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val resolver = contentResolver
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: return JSONObject().put("ok", false).put("error", "다운로드 파일 생성 실패").toString()
                    try {
                        resolver.openOutputStream(uri)?.use { out ->
                            out.write(bytes)
                            out.flush()
                        } ?: throw IllegalStateException("출력 스트림 열기 실패")
                        values.clear()
                        values.put(MediaStore.Downloads.IS_PENDING, 0)
                        resolver.update(uri, values, null, null)
                    } catch (e: Throwable) {
                        try { resolver.delete(uri, null, null) } catch (_: Throwable) {}
                        throw e
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("filename", safeName)
                        .put("location", "Downloads/paipu-review/$safeName")
                        .toString()
                } else {
                    val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
                    if (!dir.exists()) dir.mkdirs()
                    val outFile = File(dir, safeName)
                    FileOutputStream(outFile).use { out ->
                        out.write(bytes)
                        out.flush()
                    }
                    JSONObject()
                        .put("ok", true)
                        .put("filename", safeName)
                        .put("location", outFile.absolutePath)
                        .toString()
                }
            } catch (e: Throwable) {
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "파일 저장 실패")
                    .toString()
            }
        }

        @JavascriptInterface
        fun hasOverlayPermission(): Boolean {
            return Settings.canDrawOverlays(this@MainActivity)
        }

        @JavascriptInterface
        fun requestOverlayPermission() {
            runOnUiThread {
                try {
                    val i = Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName"),
                    )
                    startActivity(i)
                } catch (_: Throwable) {
                }
            }
        }

        @JavascriptInterface
        fun setFloatingBubbleEnabled(enabled: Boolean): Boolean {
            return try {
                if (enabled) {
                    if (!Settings.canDrawOverlays(this@MainActivity)) return false
                    val started = FloatingBubbleService.start(this@MainActivity, fromForeground = isActivityVisible)
                    if (started) ensureNotificationPermission()
                    started
                } else {
                    FloatingBubbleService.stop(this@MainActivity, byUser = false)
                    true
                }
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        fun isFloatingBubbleRunning(): Boolean {
            return FloatingBubbleService.isRunning
        }

        @JavascriptInterface
        fun setAppTheme(theme: String) {
            try {
                val safe = if (theme == "light") "light" else "dark"
                FloatingBubbleService.setTheme(this@MainActivity, safe)
            } catch (_: Throwable) {
            }
        }

        @JavascriptInterface
        fun updateFloatingBubble(state: String, progress: Int, queueCount: Int, detail: String, doneLabel: String) {
            try {
                val safeState = when (state) {
                    "idle", "converting", "reviewing", "done", "error" -> state
                    else -> "idle"
                }
                FloatingBubbleService.updateStatus(
                    this@MainActivity,
                    safeState,
                    progress.coerceIn(0, 100),
                    queueCount.coerceAtLeast(0),
                    detail.take(120),
                    doneLabel.take(80),
                )
            } catch (_: Throwable) {
            }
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
            try {
                ReviewForegroundService.start(
                    this@MainActivity,
                    title.take(128),
                    detail.take(512),
                    fromForeground = isActivityVisible,
                )
                ensureNotificationPermission()
            } catch (_: Throwable) {
            }
        }

        @JavascriptInterface
        fun updateBackgroundService(title: String, detail: String, progress: Int, max: Int) {
            try {
                ReviewForegroundService.update(
                    this@MainActivity,
                    title.take(128),
                    detail.take(512),
                    progress.coerceIn(0, max.coerceIn(1, 100000)),
                    max.coerceIn(1, 100000),
                )
            } catch (_: Throwable) {
            }
        }

        @JavascriptInterface
        fun stopBackgroundService() {
            bgTaskActive = false
            try {
                ReviewForegroundService.stop(this@MainActivity)
            } catch (_: Throwable) {
            }
        }

        @JavascriptInterface
        fun notifyReviewComplete(title: String, detail: String) {
            bgTaskActive = false
            try {
                if (!isActivityVisible) {
                    ReviewForegroundService.notifyComplete(this@MainActivity, title.take(128), detail.take(512))
                } else {
                    ReviewForegroundService.stop(this@MainActivity)
                }
            } catch (_: Throwable) {
            }
        }

        @JavascriptInterface
        @Synchronized
        fun verifyNativeModel(modelId: String, expectedSize: Long, expectedSha256: String): Boolean {
            return try {
                expectedSize in 65L..NativeInput.MAX_MODEL &&
                    NativeInput.matchesFile(modelFile(modelId), expectedSize, expectedSha256)
            } catch (_: Exception) {
                false
            }
        }

        @JavascriptInterface
        @Synchronized
        fun writeModelChunk(modelId: String, base64Chunk: String, append: Boolean): Boolean {
            return try {
                if (base64Chunk.length !in 1..(NativeInput.MAX_CHUNK / 3 * 4)) return false
                val f = modelFile(modelId)
                val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
                if (append && !f.isFile) return false
                if (!NativeInput.canWrite(if (append) f.length() else 0L, bytes.size)) return false
                FileOutputStream(f, append).use { it.write(bytes) }
                true
            } catch (_: Throwable) {
                false
            }
        }

        @JavascriptInterface
        @Synchronized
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
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                val label = if (engine == "pxr") "PxR 7M" else "Epsilon-Prism"
                var handle = 0L
                try {
                    require(engine == "pxr" || engine == "prism")
                    require(NativeInput.validId(modelId) && NativeInput.jsonFits(modelJson, NativeInput.MAX_JNI_JSON))
                    require(NativeInput.jsonFits(roundsJson))
                    val rounds = JSONArray(roundsJson)
                    require(rounds.length() in 1..64)
                    var events = 0
                    for (i in 0 until rounds.length()) {
                        val row = rounds.getJSONObject(i)
                        require(NativeInput.jsonFits(row.toString(), NativeInput.MAX_JNI_JSON))
                        val count = row.getJSONArray("events").length()
                        require(count in 1..1200 && row.getJSONArray("seats").length() in 1..4)
                        events += count
                    }
                    require(events <= 50000)
                    bgTaskActive = true
                    ReviewForegroundService.start(
                        this@MainActivity,
                        "$label 네이티브 복기 중",
                        "모델 로드 중…",
                        fromForeground = isActivityVisible,
                    )
                    ensureNotificationPermission()
                    if (!NativeEngine.isLoaded) {
                        throw IllegalStateException("네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).also {
                        require(it.isFile && it.length() in 65L..NativeInput.MAX_MODEL)
                    }.absolutePath
                    handle = if (engine == "pxr") {
                        NativeEngine.nativePxrLoadPt(path)
                    } else {
                        NativeEngine.nativePrismLoad(modelJson, path)
                    }
                    if (handle == 0L) {
                        throw IllegalStateException("$label 모델 파일 로드 실패 ($path)")
                    }

                    val total = rounds.length()
                    val results = JSONArray()
                    for (i in 0 until total) {
                        currentCoroutineContext().ensureActive()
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
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", "요청을 처리하지 못했습니다. 입력과 연결 상태를 확인해 주세요."),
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
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                val label = "Miai ${bot.take(1)}"
                var handle = 0L
                try {
                    require(NativeInput.validBot(bot, topK) && NativeInput.validId(modelId))
                    require(NativeInput.jsonFits(seatsJson, 128) && NativeInput.jsonFits(roundsJson))
                    val seatsArr = JSONArray(seatsJson)
                    require(seatsArr.length() in 1..4)
                    val seats = IntArray(seatsArr.length()) {
                        (seatsArr.get(it) as? Int)?.takeIf { id -> id in 0..3 } ?: error("Invalid seat")
                    }
                    require(seats.toSet().size == seats.size)
                    val roundsArr = JSONArray(roundsJson)
                    require(roundsArr.length() in 1..64)
                    var events = 0
                    val roundEventStrs = Array(roundsArr.length()) {
                        val row = roundsArr.getJSONArray(it)
                        require(row.length() in 1..1200)
                        events += row.length()
                        row.toString().also { encoded ->
                            require(NativeInput.jsonFits(encoded, NativeInput.MAX_JNI_JSON))
                        }
                    }
                    require(events <= 50000)
                    bgTaskActive = true
                    ReviewForegroundService.start(
                        this@MainActivity,
                        "$label 네이티브 복기 중",
                        "모델 로드 중…",
                        fromForeground = isActivityVisible,
                    )
                    ensureNotificationPermission()
                    if (!NativeEngine.isMikiriLoaded) {
                        throw IllegalStateException("Miai 네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).also {
                        require(it.isFile && it.length() in 65L..NativeInput.MAX_MODEL)
                    }.absolutePath
                    handle = NativeEngine.nativeMikiriLoad(path)
                    if (handle == 0L) {
                        try { modelFile(modelId).delete() } catch (_: Throwable) {}
                        throw IllegalStateException("$label 모델 파일 로드 실패 ($path)")
                    }


                    data class Task(val roundIdx: Int, val seat: Int)
                    val tasks = ArrayList<Task>(roundEventStrs.size * seats.size)
                    for (rIdx in roundEventStrs.indices) {
                        for (seat in seats) {
                            tasks.add(Task(rIdx, seat))
                        }
                    }

                    val total = tasks.size.coerceAtLeast(1)
                    val cores = Runtime.getRuntime().availableProcessors()
                    val lowRam = getSystemService(ActivityManager::class.java)?.isLowRamDevice != false
                    val threads = NativeInput.threadCount(total, cores, lowRam)
                    val doneCounter = AtomicInteger(0)

                    val initMsg = "$label · NEON ${threads}T · 0/$total 분석 시작…"
                    ReviewForegroundService.update(this@MainActivity, "$label AI 복기 중", initMsg, 0, total)
                    emitJsProgress(callbackId, 0, total, initMsg)

                    runModelTasks(tasks, threads) { task ->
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
                        currentCoroutineContext().ensureActive()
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
                    }

                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", true).put("threads", threads),
                    )
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", "Miai 모델 또는 국 데이터를 확인해 주세요."),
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
            if (!NativeInput.validCallback(callbackId)) return
            scope.launch {
                var handle = 0L
                try {
                    require(NativeInput.validBot(bot, topK) && NativeInput.validId(modelId))
                    require(seat in 0..3 && NativeInput.jsonFits(eventsJson, NativeInput.MAX_JNI_JSON))
                    require(JSONArray(eventsJson).length() in 1..1200)
                    if (!NativeEngine.isMikiriLoaded) {
                        throw IllegalStateException("Miai 네이티브 JNI 라이브러리를 로드하지 못했습니다.")
                    }
                    val path = modelFile(modelId).also {
                        require(it.isFile && it.length() in 65L..NativeInput.MAX_MODEL)
                    }.absolutePath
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
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", "요청을 처리하지 못했습니다. 입력과 연결 상태를 확인해 주세요."),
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
            if (!NativeInput.validCallback(callbackId)) return
            if (!BuildConfig.ENABLE_SELF_UPDATE) {
                emitJsCallback(
                    callbackId,
                    JSONObject()
                        .put("ok", true)
                        .put("currentVersion", BuildConfig.VERSION_NAME)
                        .put("latestVersion", BuildConfig.VERSION_NAME)
                        .put("hasUpdate", false)
                        .put("apkUrl", "")
                        .put("updateKind", "apk")
                        .put("otaUrl", "")
                        .put("releaseNotes", "")
                        .put("releases", JSONArray()),
                )
                return
            }
            scope.launch {
                try {
                    val info = SelfUpdater.checkLatest(applicationContext)
                    emitJsCallback(
                        callbackId,
                        JSONObject()
                            .put("ok", true)
                            .put("currentVersion", info.currentVersion)
                            .put("latestVersion", info.latestVersion)
                            .put("hasUpdate", info.hasUpdate)
                            .put("apkUrl", info.apkUrl)
                            .put("updateKind", info.updateKind)
                            .put("otaUrl", info.otaUrl)
                            .put("releaseNotes", info.releaseNotes)
                            .put("releases", SelfUpdater.releasesToJsonArray(info.releases)),
                    )
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", "요청을 처리하지 못했습니다. 입력과 연결 상태를 확인해 주세요."),
                    )
                }
            }
        }

        @JavascriptInterface
        fun downloadAndApplyOtaUpdate(callbackId: String, otaUrl: String, version: String) {
            if (!NativeInput.validCallback(callbackId)) return
            if (!BuildConfig.ENABLE_SELF_UPDATE) {
                emitJsCallback(
                    callbackId,
                    JSONObject().put("ok", false).put("error", "스토어 버전은 Google Play에서 업데이트됩니다."),
                )
                return
            }
            scope.launch {
                try {
                    WebBundleManager.downloadAndActivate(
                        ctx = applicationContext,
                        otaUrl = otaUrl,
                        version = version,
                        onProgress = { pct ->
                            emitJsProgress(callbackId, pct, 100, "업데이트 적용 중… $pct%")
                        },
                        onStateChanged = {
                            emitUpdateStateToJs()
                        },
                    )
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", true).put("applied", true).put("version", version),
                    )
                    runOnUiThread {
                        if (isDestroyed || isFinishing) return@runOnUiThread
                        try {
                            android.widget.Toast.makeText(
                                applicationContext,
                                "v$version 업데이트가 완료되었습니다.",
                                android.widget.Toast.LENGTH_LONG,
                            ).show()
                        } catch (_: Throwable) {
                        }
                        val targetUrl = webView.url
                            ?.takeIf { raw ->
                                try {
                                    internalOrigin(Uri.parse(raw))
                                } catch (_: Throwable) {
                                    false
                                }
                            }
                            ?: "https://appassets.androidplatform.net/index.html"
                        try {
                            scheduleOtaBootWatchdogIfNeeded()
                            webView.clearCache(true)
                            webView.loadUrl(targetUrl)
                        } catch (_: Throwable) {
                        }
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (t: Throwable) {
                    emitJsCallback(
                        callbackId,
                        JSONObject().put("ok", false).put("error", t.message ?: "웹 업데이트를 적용하지 못했습니다."),
                    )
                }
            }
        }

        @JavascriptInterface
        fun markWebBootHealthy() {
            cancelOtaBootWatchdog()
            WebBundleManager.markBootHealthy(applicationContext)
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(callbackId: String, apkUrl: String, version: String) {
            if (!NativeInput.validCallback(callbackId)) return
            if (!BuildConfig.ENABLE_SELF_UPDATE) {
                emitJsCallback(
                    callbackId,
                    JSONObject().put("ok", false).put("error", "스토어 버전은 Google Play에서 업데이트됩니다."),
                )
                return
            }
            try {
                if (!SelfUpdater.isTrustedApkUrl(apkUrl, version)) {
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
                    emitJsProgress(callbackId, 100, 100, "다운로드 완료")
                    requestInstall(readyFile, callbackId)
                    return
                }
                if (activeUpdateCbId != null) {
                    emitJsCallback(callbackId, JSONObject().put("ok", false).put("error", "업데이트가 진행 중입니다."))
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
                    JSONObject().put("ok", false).put("error", "요청을 처리하지 못했습니다. 입력과 연결 상태를 확인해 주세요."),
                )
            }
        }

        @JavascriptInterface
        fun getUpdateDownloadState(): String {
            return WebBundleManager.getOtaStateJson() ?: UpdateDownloadService.getStateJson()
        }

        @JavascriptInterface
        fun launchPendingUpdateInstall(callbackId: String) {
            if (!NativeInput.validCallback(callbackId)) return
            requestInstall(UpdateDownloadService.getReadyApkFile(), callbackId)
        }
    }

    private val otaWatchdogHandler = Handler(Looper.getMainLooper())
    private val otaBootWatchdogRunnable = Runnable {
        if (isDestroyed || isFinishing) return@Runnable
        if (!WebBundleManager.isPendingBootConfirmation(applicationContext)) return@Runnable
        if (WebBundleManager.rollbackUnhealthyBundle(applicationContext)) {
            try {
                android.widget.Toast.makeText(
                    applicationContext,
                    "업데이트 복구: 이전 안정 버전으로 되돌렸습니다.",
                    android.widget.Toast.LENGTH_LONG,
                ).show()
            } catch (_: Throwable) {
            }
            try {
                webView.clearCache(true)
                webView.loadUrl("https://appassets.androidplatform.net/index.html")
            } catch (_: Throwable) {
            }
        }
    }

    private fun scheduleOtaBootWatchdogIfNeeded() {
        otaWatchdogHandler.removeCallbacks(otaBootWatchdogRunnable)
        if (WebBundleManager.isPendingBootConfirmation(applicationContext)) {
            otaWatchdogHandler.postDelayed(otaBootWatchdogRunnable, 10_000L)
        }
    }

    private fun cancelOtaBootWatchdog() {
        otaWatchdogHandler.removeCallbacks(otaBootWatchdogRunnable)
    }

    private val installWatchdogHandler = Handler(Looper.getMainLooper())

    private fun cancelInstallStallWatchdog() {
        installWatchdogHandler.removeCallbacksAndMessages(null)
    }

    /**
     * Guards against OEM (especially Samsung One UI) PackageInstaller stalls on the 1st self-update
     * attempt: if session #1 neither completes nor receives a user-cancel broadcast, automatically
     * abandons the stuck session and advances to attempt #2 (and finally ACTION_VIEW fallback)
     * without making the user reopen the app and tap Update twice.
     */
    private fun scheduleInstallStallWatchdog(sessionId: Int, apkFile: File, attempt: Int) {
        cancelInstallStallWatchdog()
        val delayMs = if (attempt == 1) 14_000L else 18_000L
        installWatchdogHandler.postDelayed({
            if (isDestroyed) return@postDelayed
            if (SelfUpdater.activeInstallUserAborted) return@postDelayed
            if (SelfUpdater.activeInstallSessionId != sessionId) return@postDelayed
            // Session is still wedged on the old process -> clear stuck notif & advance automatically
            InstallResultReceiver.clearInstallingNotification(applicationContext)
            SelfUpdater.abandonAllMySessions(applicationContext)
            if (attempt == 1 && apkFile.isFile) {
                requestInstall(apkFile, callbackId = null, attempt = 2)
            } else if (attempt == 2 && apkFile.isFile) {
                SelfUpdater.clearActiveInstallTracking()
                try {
                    SelfUpdater.markSelfUpdatePending(applicationContext)
                    SelfUpdater.launchInstaller(this@MainActivity, apkFile)
                } catch (_: Throwable) {
                }
            } else {
                SelfUpdater.clearActiveInstallTracking()
            }
        }, delayMs)
    }

    private fun maybeRecoverStalledInstallOnResume() {
        val sid = SelfUpdater.activeInstallSessionId
        val attempt = SelfUpdater.activeInstallAttempt
        val apkFile = SelfUpdater.activeInstallApkFile
        val elapsed = System.currentTimeMillis() - SelfUpdater.activeInstallStartedMs
        if (sid < 0 || attempt != 1 || apkFile == null || !apkFile.isFile || elapsed < 600L) return
        // Give any in-flight STATUS_FAILURE_ABORTED broadcast 900ms to arrive so an explicit user
        // Cancel is respected; if the 1st session was silently dropped by the OS, auto-run attempt #2.
        installWatchdogHandler.postDelayed({
            if (isDestroyed || !isActivityVisible) return@postDelayed
            if (SelfUpdater.activeInstallUserAborted) return@postDelayed
            if (SelfUpdater.activeInstallSessionId != sid || SelfUpdater.activeInstallAttempt != 1) return@postDelayed
            InstallResultReceiver.clearInstallingNotification(applicationContext)
            SelfUpdater.abandonAllMySessions(applicationContext)
            requestInstall(apkFile, callbackId = null, attempt = 2)
        }, 900L)
    }

    companion object {
        @Volatile
        private var activeInstance: WeakReference<MainActivity>? = null

        @Volatile
        var isForegroundActivityActive: Boolean = false

        fun launchSystemInstallerFromActivity(confirmIntent: Intent, sessionId: Int = -1): Boolean {
            val act = activeInstance?.get() ?: return false
            if (act.isFinishing || act.isDestroyed) return false
            // Launch confirmation dialog directly on top of MainActivity (without NEW_TASK or premature
            // finish()) so Android / Samsung PackageInstaller never drops or wedges the 1st session.
            val launchIntent = Intent(confirmIntent)
            act.runOnUiThread {
                if (act.isFinishing || act.isDestroyed) return@runOnUiThread
                try {
                    act.startActivity(launchIntent)
                } catch (_: Throwable) {
                    try {
                        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        act.startActivity(launchIntent)
                    } catch (_: Throwable) {
                        InstallResultReceiver.clearInstallingNotification(act.applicationContext)
                        if (sessionId >= 0 && SelfUpdater.activeInstallSessionId == sessionId) {
                            SelfUpdater.clearActiveInstallTracking()
                        }
                    }
                }
            }
            return true
        }

        fun triggerAutoRetryInstall(apkFile: File): Boolean {
            val act = activeInstance?.get()
            if (act != null && !act.isFinishing && !act.isDestroyed) {
                act.runOnUiThread {
                    if (!act.isFinishing && !act.isDestroyed) {
                        act.requestInstall(apkFile, callbackId = null, attempt = 2)
                    }
                }
                return true
            }
            return false
        }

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
            "vision-yolo26n" to (
                "https://raw.githubusercontent.com/nikmomo/Mahjong-YOLO/main/models/nano/mahjong-yolo26n.onnx" to
                    "mahjong-yolo26n.onnx"
            ),
        )
    }
}
