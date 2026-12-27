package dev.paipureview.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Translucent draggable floating overlay bubble (like translation apps) for quick paipu review.
 * - Disabled by default; requires SYSTEM_ALERT_WINDOW ("Display over other apps").
 * - Tapping the bubble opens a compact focusable card that reads Android's ClipboardManager
 *   in-place without leaving the active game (Mahjong Soul / Tenhou / Riichi City).
 * - Supports instant background review and sequential queueing when copying additional links.
 */
class FloatingBubbleService : Service() {

    private lateinit var windowManager: WindowManager
    private val mainHandler = Handler(Looper.getMainLooper())

    private var bubbleView: FrameLayout? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var bubbleCircle: TextView? = null
    private var bubbleIcon: TenboIconView? = null
    private var bubbleBadge: TextView? = null

    private var dismissView: FrameLayout? = null
    private var dismissCircle: TextView? = null
    private var dismissOver = false

    private var cardView: LinearLayout? = null
    private var cardParams: WindowManager.LayoutParams? = null
    private var cardStatusTitle: TextView? = null
    private var cardStatusSub: TextView? = null
    private var cardPrimaryBtn: TextView? = null

    private var clipboardManager: ClipboardManager? = null
    private var clipListenerRegistered = false

    // Live state pushed from JS app
    private var reviewState: String = "idle" // idle | converting | reviewing | done | error
    private var reviewProgress: Int = 0
    private var queueCount: Int = 0
    private var statusDetail: String = ""
    private var lastDoneLabel: String = ""

    // Detected clipboard paipu state
    private var detectedUrl: String = ""
    private var detectedPlatform: String = ""
    private var lastEnqueuedUrl: String = ""

    private val doneResetRunnable = Runnable {
        if (reviewState == "done") {
            reviewState = "idle"
            updateBubbleVisual()
        }
    }

    private val clipChangedListener = ClipboardManager.OnPrimaryClipChangedListener {
        mainHandler.post {
            val found = readClipboardPaipu()
            if (found != null && found.first != lastEnqueuedUrl && found.first != detectedUrl) {
                detectedUrl = found.first
                detectedPlatform = found.second
                updateBubbleVisual()
                if (cardView != null) {
                    refreshCardContent()
                } else {
                    openPopupCard(autoReadClipboard = false)
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        clipboardManager = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                val byUser = intent.getBooleanExtra(EXTRA_BY_USER, false)
                stopBubbleInternal(byUser)
                return START_NOT_STICKY
            }
            ACTION_SET_THEME -> {
                val raw = intent.getStringExtra(EXTRA_THEME).orEmpty()
                if (raw == "light" || raw == "dark") {
                    saveAppThemePref(this, raw)
                }
                updateBubbleVisual()
                if (cardView != null) {
                    openPopupCard(autoReadClipboard = false)
                }
                return START_STICKY
            }
            ACTION_UPDATE_STATUS -> {
                reviewState = intent.getStringExtra(EXTRA_STATE) ?: reviewState
                reviewProgress = intent.getIntExtra(EXTRA_PROGRESS, reviewProgress).coerceIn(0, 100)
                queueCount = intent.getIntExtra(EXTRA_QUEUE_COUNT, queueCount).coerceAtLeast(0)
                statusDetail = intent.getStringExtra(EXTRA_DETAIL) ?: statusDetail
                val doneLbl = intent.getStringExtra(EXTRA_DONE_LABEL)
                if (!doneLbl.isNullOrBlank()) lastDoneLabel = doneLbl
                if (reviewState == "done") {
                    mainHandler.removeCallbacks(doneResetRunnable)
                    mainHandler.postDelayed(doneResetRunnable, 5000L)
                } else {
                    mainHandler.removeCallbacks(doneResetRunnable)
                }
                updateBubbleVisual()
                if (cardView != null) refreshCardContent()
                return START_STICKY
            }
            else -> {
                if (!Settings.canDrawOverlays(this)) {
                    // Satisfy foreground contract safely before stopping when started via startForegroundService.
                    startForegroundCompat()
                    try {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                    } catch (_: Throwable) {
                    }
                    stopSelf()
                    return START_NOT_STICKY
                }
                if (!startForegroundCompat()) {
                    isRunning = false
                    stopSelf()
                    return START_NOT_STICKY
                }
                isRunning = true
                ensureBubbleAttached()
                registerClipListenerSafe()
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        unregisterClipListenerSafe()
        removeDismissView()
        removeCardView()
        removeBubbleView()
        isRunning = false
        super.onDestroy()
    }

    private fun stopBubbleInternal(byUser: Boolean) {
        mainHandler.removeCallbacksAndMessages(null)
        unregisterClipListenerSafe()
        removeDismissView()
        removeCardView()
        removeBubbleView()
        isRunning = false
        if (byUser) {
            try {
                onClosedByUser?.invoke()
            } catch (_: Throwable) {
            }
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun startForegroundCompat(): Boolean {
        return try {
            val notif = buildNotification()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(NOTIF_ID, notif)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "플로팅 빠른 복기 버블",
                NotificationManager.IMPORTANCE_MIN,
            ).apply {
                description = "다른 앱 위에 표시되는 패보 빠른 복기 버블"
                setShowBadge(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPi = PendingIntent.getActivity(
            this,
            10,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = Intent(this, FloatingBubbleService::class.java).apply {
            action = ACTION_STOP
            putExtra(EXTRA_BY_USER, true)
        }
        val stopPi = PendingIntent.getService(
            this,
            11,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("패보 빠른 복기 버블 실행 중")
            .setContentText("패보 링크 복사 후 화면의 반투명 버블을 탭해 바로 복기하세요.")
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openPi)
            .addAction(0, "버블 끄기", stopPi)
            .build()
    }

    private fun registerClipListenerSafe() {
        if (clipListenerRegistered) return
        try {
            clipboardManager?.addPrimaryClipChangedListener(clipChangedListener)
            clipListenerRegistered = true
        } catch (_: Throwable) {
        }
    }

    private fun unregisterClipListenerSafe() {
        if (!clipListenerRegistered) return
        try {
            clipboardManager?.removePrimaryClipChangedListener(clipChangedListener)
        } catch (_: Throwable) {
        }
        clipListenerRegistered = false
    }

    private fun dp(v: Float): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, resources.displayMetrics).toInt()

    private fun screenSize(): Pair<Int, Int> {
        val dm = resources.displayMetrics
        return dm.widthPixels to dm.heightPixels
    }

    private fun overlayWindowType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

    private fun ensureBubbleAttached() {
        if (bubbleView != null) {
            updateBubbleVisual()
            return
        }
        val sizePx = dp(52f)
        val badgeSizePx = dp(20f)
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val (sw, sh) = screenSize()
        val savedX = prefs.getInt(KEY_POS_X, sw - sizePx - dp(10f)).coerceIn(0, (sw - sizePx).coerceAtLeast(0))
        val savedY = prefs.getInt(KEY_POS_Y, (sh * 0.35f).toInt()).coerceIn(dp(24f), (sh - sizePx - dp(24f)).coerceAtLeast(dp(24f)))

        val root = FrameLayout(this)
        val circle = TextView(this).apply {
            gravity = Gravity.CENTER
            text = ""
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            elevation = dp(4f).toFloat()
        }
        val circleLp = FrameLayout.LayoutParams(sizePx, sizePx).apply {
            gravity = Gravity.CENTER
            topMargin = dp(4f)
            rightMargin = dp(4f)
        }
        root.addView(circle, circleLp)

        val iconSizePx = dp(34f)
        val icon = TenboIconView(this).apply {
            elevation = dp(5f).toFloat()
        }
        val iconLp = FrameLayout.LayoutParams(iconSizePx, iconSizePx).apply {
            gravity = Gravity.CENTER
            topMargin = dp(4f)
            rightMargin = dp(4f)
        }
        root.addView(icon, iconLp)

        val badge = TextView(this).apply {
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(4f), 0, dp(4f), 0)
            visibility = View.GONE
            elevation = dp(6f).toFloat()
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(10f).toFloat()
                setColor(Color.parseColor("#EF4444"))
                setStroke(dp(1.5f), Color.parseColor("#0F172A"))
            }
        }
        val badgeLp = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            badgeSizePx,
        ).apply {
            gravity = Gravity.TOP or Gravity.END
        }
        badge.minWidth = badgeSizePx
        root.addView(badge, badgeLp)

        val params = WindowManager.LayoutParams(
            sizePx + dp(8f),
            sizePx + dp(8f),
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = savedX
            y = savedY
        }

        val touchSlop = dp(8f).toFloat()
        val dismissTargetMarginBottom = dp(42f)
        val dismissTargetSize = dp(58f)
        val dismissHitRadius = dp(64f).toFloat()
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0
        var startY = 0
        var dragging = false

        root.setOnTouchListener { _, ev ->
            when (ev.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    startX = params.x
                    startY = params.y
                    dragging = false
                    dismissOver = false
                    root.alpha = 0.96f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downRawX
                    val dy = ev.rawY - downRawY
                    if (!dragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                        dragging = true
                        removeCardView()
                        showDismissView(dismissTargetSize, dismissTargetMarginBottom)
                    }
                    if (dragging) {
                        val (cw, ch) = screenSize()
                        params.x = (startX + dx.toInt()).coerceIn(dp(4f), (cw - sizePx - dp(4f)).coerceAtLeast(dp(4f)))
                        params.y = (startY + dy.toInt()).coerceIn(dp(12f), (ch - sizePx - dp(12f)).coerceAtLeast(dp(12f)))
                        try {
                            windowManager.updateViewLayout(root, params)
                        } catch (_: Throwable) {
                        }
                        val bCx = params.x + (sizePx + dp(8f)) / 2f
                        val bCy = params.y + (sizePx + dp(8f)) / 2f
                        val dCx = cw / 2f
                        val dCy = ch - dismissTargetMarginBottom - dismissTargetSize / 2f
                        val nowOver = hypot((bCx - dCx).toDouble(), (bCy - dCy).toDouble()) <= dismissHitRadius
                        if (nowOver != dismissOver) {
                            dismissOver = nowOver
                            updateDismissVisual(nowOver)
                            root.animate().scaleX(if (nowOver) 0.86f else 1f).scaleY(if (nowOver) 0.86f else 1f).setDuration(110L).start()
                            if (nowOver) {
                                try {
                                    root.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                                } catch (_: Throwable) {
                                }
                            }
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    val shouldDismiss = dragging && ev.actionMasked == MotionEvent.ACTION_UP && dismissOver
                    dismissOver = false
                    removeDismissView()
                    root.animate().cancel()
                    root.scaleX = 1f
                    root.scaleY = 1f
                    if (shouldDismiss) {
                        stopBubbleInternal(byUser = true)
                        return@setOnTouchListener true
                    }
                    if (dragging) {
                        // Allow free placement anywhere on screen (edges or center) without forced side snapping.
                        val (cw, ch) = screenSize()
                        params.x = params.x.coerceIn(dp(4f), (cw - sizePx - dp(4f)).coerceAtLeast(dp(4f)))
                        params.y = params.y.coerceIn(dp(12f), (ch - sizePx - dp(12f)).coerceAtLeast(dp(12f)))
                        try {
                            windowManager.updateViewLayout(root, params)
                        } catch (_: Throwable) {
                        }
                        prefs.edit().putInt(KEY_POS_X, params.x).putInt(KEY_POS_Y, params.y).apply()
                    } else if (ev.actionMasked == MotionEvent.ACTION_UP) {
                        if (cardView != null) {
                            removeCardView()
                        } else {
                            openPopupCard(autoReadClipboard = true)
                        }
                    }
                    updateBubbleVisual()
                    true
                }
                else -> false
            }
        }

        bubbleView = root
        bubbleParams = params
        bubbleCircle = circle
        bubbleIcon = icon
        bubbleBadge = badge
        updateBubbleVisual()
        try {
            windowManager.addView(root, params)
        } catch (_: Throwable) {
            bubbleView = null
            bubbleParams = null
        }
    }

    private fun showDismissView(circleSizePx: Int, bottomMarginPx: Int) {
        if (dismissView != null) return
        val containerSize = circleSizePx + dp(20f)
        val wrapper = FrameLayout(this)
        val circle = TextView(this).apply {
            gravity = Gravity.CENTER
            text = "✕"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            typeface = Typeface.DEFAULT_BOLD
            elevation = dp(6f).toFloat()
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#BF0F172A"))
                setStroke(dp(2f), Color.parseColor("#CCFFFFFF"))
            }
        }
        val lp = FrameLayout.LayoutParams(circleSizePx, circleSizePx).apply {
            gravity = Gravity.CENTER
        }
        wrapper.addView(circle, lp)
        wrapper.alpha = 0f
        wrapper.translationY = dp(18f).toFloat()

        val wmParams = WindowManager.LayoutParams(
            containerSize,
            containerSize,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
            y = (bottomMarginPx - dp(10f)).coerceAtLeast(0)
        }
        try {
            windowManager.addView(wrapper, wmParams)
            dismissView = wrapper
            dismissCircle = circle
            wrapper.animate().alpha(1f).translationY(0f).setDuration(140L).start()
        } catch (_: Throwable) {
            dismissView = null
            dismissCircle = null
        }
    }

    private fun updateDismissVisual(hovered: Boolean) {
        val circle = dismissCircle ?: return
        circle.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(if (hovered) Color.parseColor("#E6EF4444") else Color.parseColor("#BF0F172A"))
            setStroke(dp(2f), if (hovered) Color.parseColor("#FFFCA5A5") else Color.parseColor("#CCFFFFFF"))
        }
        circle.animate()
            .scaleX(if (hovered) 1.18f else 1f)
            .scaleY(if (hovered) 1.18f else 1f)
            .setDuration(110L)
            .start()
    }

    private fun removeDismissView() {
        val v = dismissView ?: return
        dismissView = null
        dismissCircle = null
        try {
            v.animate().cancel()
            windowManager.removeView(v)
        } catch (_: Throwable) {
        }
    }

    private fun updateBubbleVisual() {
        val root = bubbleView ?: return
        val circle = bubbleCircle ?: return
        val icon = bubbleIcon ?: return
        val badge = bubbleBadge ?: return

        val isActiveWork = reviewState == "converting" || reviewState == "reviewing"
        val hasNewClip = detectedUrl.isNotBlank() && detectedUrl != lastEnqueuedUrl

        val fillColor: Int
        val strokeColor: Int
        val label: String
        val showIcon: Boolean
        val alphaVal: Float

        when {
            isActiveWork -> {
                fillColor = Color.parseColor("#E64F46E5")
                strokeColor = Color.parseColor("#A5B4FC")
                label = if (reviewState == "reviewing" && reviewProgress > 0) "${reviewProgress}%" else "…"
                showIcon = false
                alphaVal = 0.92f
            }
            hasNewClip -> {
                fillColor = Color.parseColor("#EB059669")
                strokeColor = Color.parseColor("#6EE7B7")
                label = ""
                showIcon = true
                alphaVal = 0.94f
            }
            reviewState == "done" -> {
                fillColor = Color.parseColor("#E616A34A")
                strokeColor = Color.parseColor("#86EFAC")
                label = "✓"
                showIcon = false
                alphaVal = 0.92f
            }
            else -> {
                fillColor = Color.parseColor("#BF1E293B")
                strokeColor = Color.parseColor("#99818CF8")
                label = ""
                showIcon = true
                alphaVal = 0.72f
            }
        }

        circle.text = label
        circle.setTextSize(TypedValue.COMPLEX_UNIT_SP, if (label.length >= 3) 12f else 16f)
        circle.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(fillColor)
            setStroke(dp(2f), strokeColor)
        }
        icon.visibility = if (showIcon) View.VISIBLE else View.GONE
        root.alpha = alphaVal

        if (queueCount > 0) {
            badge.text = "+$queueCount"
            (badge.background as? GradientDrawable)?.setColor(Color.parseColor("#6366F1"))
            badge.visibility = View.VISIBLE
        } else if (hasNewClip) {
            badge.text = "!"
            (badge.background as? GradientDrawable)?.setColor(Color.parseColor("#F59E0B"))
            badge.visibility = View.VISIBLE
        } else {
            badge.visibility = View.GONE
        }
    }

    /**
     * Line-art crossed tenbo icon modeled directly after paipu-review's favicon.svg
     * (Honba +22 deg & Riichi -28 deg sticks with crimson center dot, stroke-only with no box background).
     */
    private class TenboIconView(ctx: Context) : View(ctx) {
        private val honbaStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#CBD5E1")
            strokeWidth = 2.9f
            strokeJoin = Paint.Join.MITER
        }
        private val honbaDot = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#F1F5F9")
        }
        private val clearMask = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
        }
        private val riichiStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.WHITE
            strokeWidth = 3.1f
            strokeJoin = Paint.Join.MITER
        }
        private val riichiDot = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#F43F5E")
        }
        private val stickRect = RectF(-24.2f, -5.2f, 24.2f, 5.2f)
        private val maskRect = RectF(-27.6f, -8.2f, 27.6f, 8.2f)

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return
            val scale = minOf(w, h) / 60f

            val layer = canvas.saveLayer(0f, 0f, w, h, null)
            canvas.save()
            canvas.translate(w / 2f, h / 2f)
            canvas.scale(scale, scale)

            // Bottom stick: Honba / 100-pt tenbo (+22 deg), outline + 4 dots
            canvas.save()
            canvas.rotate(22f)
            canvas.drawRoundRect(stickRect, 0.8f, 0.8f, honbaStroke)
            canvas.drawCircle(-18.6f, 0f, 1.9f, honbaDot)
            canvas.drawCircle(-13.1f, 0f, 1.9f, honbaDot)
            canvas.drawCircle(13.1f, 0f, 1.9f, honbaDot)
            canvas.drawCircle(18.6f, 0f, 1.9f, honbaDot)
            canvas.restore()

            // Knockout crossing region so Honba outline stops cleanly behind Riichi stick
            canvas.save()
            canvas.rotate(-28f)
            canvas.drawRoundRect(maskRect, 1.0f, 1.0f, clearMask)
            // Top stick: Riichi / 1000-pt tenbo (-28 deg), crisp white outline + crimson center dot
            canvas.drawRoundRect(stickRect, 0.8f, 0.8f, riichiStroke)
            canvas.drawCircle(0f, 0f, 3.5f, riichiDot)
            canvas.restore()

            canvas.restore()
            canvas.restoreToCount(layer)
        }
    }

    private fun isLightTheme(): Boolean {
        return try {
            val saved = getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getString(KEY_APP_THEME, null)
            when (saved) {
                "light" -> true
                "dark" -> false
                else -> (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) != Configuration.UI_MODE_NIGHT_YES
            }
        } catch (_: Throwable) {
            false
        }
    }

    private fun openPopupCard(autoReadClipboard: Boolean) {
        removeCardView()
        val bp = bubbleParams ?: return
        val (sw, sh) = screenSize()
        val cardW = dp(252f).coerceAtMost(sw - dp(24f))
        val light = isLightTheme()

        val cardBgColor = Color.parseColor(if (light) "#F8FFFFFF" else "#F0111827")
        val cardStrokeColor = Color.parseColor(if (light) "#CBD5E1" else "#475569")
        val titleColor = if (light) Color.parseColor("#0F172A") else Color.WHITE
        val subColor = Color.parseColor(if (light) "#475569" else "#CBD5E1")
        val closeColor = Color.parseColor(if (light) "#64748B" else "#94A3B8")
        val openBgColor = Color.parseColor(if (light) "#F1F5F9" else "#1E293B")
        val openStrokeColor = Color.parseColor(if (light) "#CBD5E1" else "#334155")
        val openTextColor = Color.parseColor(if (light) "#1E293B" else "#E2E8F0")
        val offBgColor = Color.parseColor(if (light) "#FEF2F2" else "#2A161A")
        val offStrokeColor = Color.parseColor(if (light) "#FECACA" else "#7F1D1D")
        val offTextColor = Color.parseColor(if (light) "#DC2626" else "#FCA5A5")

        val card = object : LinearLayout(this@FloatingBubbleService) {
            private var clipCheckedOnFocus = false

            override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
                super.onWindowFocusChanged(hasWindowFocus)
                if (hasWindowFocus && autoReadClipboard && !clipCheckedOnFocus) {
                    clipCheckedOnFocus = true
                    postDelayed({
                        inspectClipboardAndRefresh()
                    }, 30)
                }
            }

            override fun dispatchKeyEvent(event: KeyEvent): Boolean {
                if (event.keyCode == KeyEvent.KEYCODE_BACK && event.action == KeyEvent.ACTION_UP) {
                    removeCardView()
                    return true
                }
                return super.dispatchKeyEvent(event)
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding(dp(14f), dp(12f), dp(14f), dp(12f))
            elevation = dp(10f).toFloat()
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(14f).toFloat()
                setColor(cardBgColor)
                setStroke(dp(1.2f), cardStrokeColor)
            }
        }

        val headerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val titleView = TextView(this).apply {
            text = "클립보드 확인 중…"
            setTextColor(titleColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f)
            typeface = Typeface.DEFAULT_BOLD
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val closeX = TextView(this).apply {
            text = "×"
            gravity = Gravity.CENTER
            setTextColor(closeColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setPadding(dp(8f), dp(2f), dp(2f), dp(2f))
            setOnClickListener { removeCardView() }
        }
        headerRow.addView(titleView)
        headerRow.addView(closeX)
        card.addView(headerRow)

        val subView = TextView(this).apply {
            setTextColor(subColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.MIDDLE
            setPadding(0, dp(4f), 0, dp(10f))
        }
        card.addView(subView)

        val primaryBtn = TextView(this).apply {
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(12f), dp(9f), dp(12f), dp(9f))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(9f).toFloat()
                setColor(Color.parseColor("#6366F1"))
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(8f)
            }
        }
        card.addView(primaryBtn)

        val footerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val openAppBtn = TextView(this).apply {
            text = "앱 열기"
            gravity = Gravity.CENTER
            setTextColor(openTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(8f), dp(7f), dp(8f), dp(7f))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(8f).toFloat()
                setColor(openBgColor)
                setStroke(dp(1f), openStrokeColor)
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(6f)
            }
            setOnClickListener {
                removeCardView()
                openMainApp()
            }
        }
        val turnOffBtn = TextView(this).apply {
            text = "버블 끄기"
            gravity = Gravity.CENTER
            setTextColor(offTextColor)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            typeface = Typeface.DEFAULT_BOLD
            setPadding(dp(8f), dp(7f), dp(8f), dp(7f))
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = dp(8f).toFloat()
                setColor(offBgColor)
                setStroke(dp(1f), offStrokeColor)
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setOnClickListener {
                stopBubbleInternal(byUser = true)
            }
        }
        footerRow.addView(openAppBtn)
        footerRow.addView(turnOffBtn)
        card.addView(footerRow)

        val bubbleOnRight = bp.x + dp(26f) > sw / 2
        val cardX = if (bubbleOnRight) {
            (bp.x - cardW - dp(8f)).coerceAtLeast(dp(12f))
        } else {
            (bp.x + dp(60f)).coerceAtMost((sw - cardW - dp(12f)).coerceAtLeast(dp(12f)))
        }
        val cardY = bp.y.coerceIn(dp(24f), (sh - dp(210f)).coerceAtLeast(dp(24f)))

        // Intentionally focusable (without FLAG_NOT_FOCUSABLE) so Android 10+ grants ClipboardManager
        // access immediately when the card opens, while FLAG_WATCH_OUTSIDE_TOUCH closes it on outside tap.
        val cParams = WindowManager.LayoutParams(
            cardW,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayWindowType(),
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = cardX
            y = cardY
        }

        card.setOnTouchListener { _, ev ->
            if (ev.actionMasked == MotionEvent.ACTION_OUTSIDE) {
                removeCardView()
                true
            } else {
                false
            }
        }

        cardView = card
        cardParams = cParams
        cardStatusTitle = titleView
        cardStatusSub = subView
        cardPrimaryBtn = primaryBtn

        refreshCardContent()
        try {
            windowManager.addView(card, cParams)
            card.requestFocus()
            if (autoReadClipboard) {
                // Fallback read in case focus callback already fired synchronously
                mainHandler.postDelayed({
                    if (cardView === card) inspectClipboardAndRefresh()
                }, 140)
            }
        } catch (_: Throwable) {
            cardView = null
            cardParams = null
        }
    }

    private fun inspectClipboardAndRefresh() {
        val found = readClipboardPaipu()
        if (found != null) {
            detectedUrl = found.first
            detectedPlatform = found.second
        } else {
            detectedUrl = ""
            detectedPlatform = ""
        }
        updateBubbleVisual()
        refreshCardContent()
    }

    private fun refreshCardContent() {
        val title = cardStatusTitle ?: return
        val sub = cardStatusSub ?: return
        val btn = cardPrimaryBtn ?: return

        val isBusy = reviewState == "converting" || reviewState == "reviewing"
        val hasClip = detectedUrl.isNotBlank()
        val isNewClip = hasClip && detectedUrl != lastEnqueuedUrl
        val light = isLightTheme()
        val secondaryBtnBg = Color.parseColor(if (light) "#E2E8F0" else "#334155")
        val secondaryBtnText = if (light) Color.parseColor("#0F172A") else Color.WHITE

        if (isNewClip) {
            title.text = "$detectedPlatform 패보 링크 감지됨"
            val qInfo = if (isBusy) {
                val qTxt = if (queueCount > 0) " · 대기 ${queueCount}건" else ""
                "현재 복기 중 (${reviewProgress}%$qTxt)\n${compactUrlPreview(detectedUrl)}"
            } else {
                compactUrlPreview(detectedUrl)
            }
            sub.text = qInfo
            btn.visibility = View.VISIBLE
            btn.text = if (isBusy) "복기 큐에 추가 (+${queueCount + 1})" else "즉시 복기"
            btn.setTextColor(Color.WHITE)
            (btn.background as? GradientDrawable)?.setColor(
                if (isBusy) Color.parseColor("#4F46E5") else Color.parseColor("#059669"),
            )
            btn.setOnClickListener {
                val urlToRun = detectedUrl
                if (urlToRun.isNotBlank()) {
                    lastEnqueuedUrl = urlToRun
                    detectedUrl = ""
                    detectedPlatform = ""
                    dispatchEnqueue(urlToRun)
                    removeCardView()
                    updateBubbleVisual()
                }
            }
        } else if (isBusy) {
            val qTxt = if (queueCount > 0) " · 대기 ${queueCount}건" else ""
            title.text = if (reviewState == "converting") "패보 변환 중…$qTxt" else "AI 복기 진행 중 (${reviewProgress}%$qTxt)"
            sub.text = if (statusDetail.isNotBlank()) {
                "$statusDetail\n새 링크 복사 후 버블을 탭하면 큐에 추가됩니다."
            } else {
                "새 패보 링크를 복사한 뒤 버블을 탭하면 복기 큐에 바로 추가됩니다."
            }
            btn.visibility = View.VISIBLE
            btn.text = "클립보드 다시 확인"
            btn.setTextColor(secondaryBtnText)
            (btn.background as? GradientDrawable)?.setColor(secondaryBtnBg)
            btn.setOnClickListener { inspectClipboardAndRefresh() }
        } else if (reviewState == "done") {
            title.text = "AI 복기 완료!"
            sub.text = if (lastDoneLabel.isNotBlank()) {
                "$lastDoneLabel\n새 패보 링크 복사 후 탭하면 바로 다음 복기를 시작합니다."
            } else {
                "앱을 열어 복기 결과를 확인하거나 새 링크를 복사해 주세요."
            }
            btn.visibility = View.VISIBLE
            btn.text = "결과 바로 보기"
            btn.setTextColor(Color.WHITE)
            (btn.background as? GradientDrawable)?.setColor(Color.parseColor("#16A34A"))
            btn.setOnClickListener {
                removeCardView()
                openMainApp()
            }
        } else {
            title.text = if (hasClip) "이미 복기 요청된 링크" else "감지된 패보 링크 없음"
            sub.text = if (hasClip) {
                "${compactUrlPreview(detectedUrl)}\n같은 링크를 다시 복기하거나 새 링크를 복사해 주세요."
            } else {
                "작혼·천봉·마작일번가·홀로마작 패보 링크를 복사한 뒤 버블을 탭하세요."
            }
            btn.visibility = View.VISIBLE
            if (hasClip) {
                btn.text = "이 링크 다시 복기"
                btn.setTextColor(Color.WHITE)
                (btn.background as? GradientDrawable)?.setColor(Color.parseColor("#4F46E5"))
                btn.setOnClickListener {
                    val urlToRun = detectedUrl
                    if (urlToRun.isNotBlank()) {
                        dispatchEnqueue(urlToRun)
                        removeCardView()
                    }
                }
            } else {
                btn.text = "클립보드 다시 확인"
                btn.setTextColor(secondaryBtnText)
                (btn.background as? GradientDrawable)?.setColor(secondaryBtnBg)
                btn.setOnClickListener { inspectClipboardAndRefresh() }
            }
        }
    }

    private fun removeCardView() {
        val cv = cardView ?: return
        cardView = null
        cardParams = null
        cardStatusTitle = null
        cardStatusSub = null
        cardPrimaryBtn = null
        try {
            windowManager.removeView(cv)
        } catch (_: Throwable) {
        }
    }

    private fun removeBubbleView() {
        val bv = bubbleView ?: return
        bubbleView = null
        bubbleParams = null
        bubbleCircle = null
        bubbleIcon = null
        bubbleBadge = null
        try {
            windowManager.removeView(bv)
        } catch (_: Throwable) {
        }
    }

    private fun dispatchEnqueue(url: String) {
        val handler = onEnqueuePaipu
        if (handler != null) {
            try {
                handler.invoke(url)
                return
            } catch (_: Throwable) {
            }
        }
        // Fallback if MainActivity was destroyed by the OS: bring up MainActivity with the URL.
        val i = Intent(this, MainActivity::class.java).apply {
            action = ACTION_ENQUEUE_PAIPU
            putExtra(EXTRA_PAIPU_URL, url)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        try {
            startActivity(i)
        } catch (_: Throwable) {
        }
    }

    private fun openMainApp() {
        val i = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        try {
            startActivity(i)
        } catch (_: Throwable) {
        }
    }

    private fun readClipboardPaipu(): Pair<String, String>? {
        return try {
            val cm = clipboardManager ?: return null
            if (!cm.hasPrimaryClip()) return null
            val desc = cm.primaryClipDescription
            if (desc != null &&
                !desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN) &&
                !desc.hasMimeType(ClipDescription.MIMETYPE_TEXT_HTML) &&
                !desc.hasMimeType("text/*")
            ) {
                return null
            }
            val clip = cm.primaryClip ?: return null
            if (clip.itemCount <= 0) return null
            val item = clip.getItemAt(0) ?: return null
            val raw = item.text?.toString()
                ?: if (item.uri == null && item.intent == null) item.coerceToText(this)?.toString().orEmpty() else ""
            detectPaipuLink(raw)
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        private const val CHANNEL_ID = "paipu_floating_bubble"
        private const val NOTIF_ID = 4215
        private const val PREFS_NAME = "paipu_floating_bubble_prefs"
        private const val KEY_POS_X = "pos_x"
        private const val KEY_POS_Y = "pos_y"
        private const val KEY_APP_THEME = "app_theme"

        const val ACTION_START = "dev.paipureview.app.BUBBLE_START"
        const val ACTION_STOP = "dev.paipureview.app.BUBBLE_STOP"
        const val ACTION_UPDATE_STATUS = "dev.paipureview.app.BUBBLE_STATUS"
        const val ACTION_SET_THEME = "dev.paipureview.app.BUBBLE_SET_THEME"
        const val ACTION_ENQUEUE_PAIPU = "dev.paipureview.app.BUBBLE_ENQUEUE"

        const val EXTRA_BY_USER = "by_user"
        const val EXTRA_STATE = "state"
        const val EXTRA_PROGRESS = "progress"
        const val EXTRA_QUEUE_COUNT = "queue_count"
        const val EXTRA_DETAIL = "detail"
        const val EXTRA_DONE_LABEL = "done_label"
        const val EXTRA_PAIPU_URL = "paipu_url"
        const val EXTRA_THEME = "theme"

        @Volatile
        var isRunning: Boolean = false

        @Volatile
        var onEnqueuePaipu: ((String) -> Unit)? = null

        @Volatile
        var onClosedByUser: (() -> Unit)? = null

        private val RE_LOCAL_PATH = Regex("^(?:[a-zA-Z]:[\\\\/]|\\\\\\\\|file:|/)", RegexOption.IGNORE_CASE)
        private val RE_MAJSOUL_ID = Regex("\\d{6}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
        private val RE_MAJSOUL_URL = Regex("https?://[^/\\s]*(?:mahjongsoul|maj-soul|majsoul)[^\\s]*[?&]paipu=", RegexOption.IGNORE_CASE)
        private val RE_TENHOU_ID = Regex("\\d{10}gm-[0-9a-f]{4}-[0-9a-f]{4,5}-[0-9a-f]{8}", RegexOption.IGNORE_CASE)
        private val RE_TENHOU_URL = Regex("https?://[^/\\s]*tenhou\\.net/[^\\s]*[?&]log=", RegexOption.IGNORE_CASE)
        private val RE_RIICHICITY_URL = Regex("https?://[^/\\s]*(?:mahjong-jp\\.com|riichicity\\.com)", RegexOption.IGNORE_CASE)
        private val RE_RIICHICITY_ID = Regex("^[a-zA-Z0-9]{20}(?:@[0-3])?$")
        private val RE_HOLO_UUID = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
        private val RE_HOLO_URL = Regex("https?://[^/\\s]*(?:holo-jong\\.com|holo-paipu)", RegexOption.IGNORE_CASE)

        fun detectPaipuLink(raw: String): Pair<String, String>? {
            val s = raw.trim()
            if (s.isEmpty() || s.length > 420 || s.contains('\n')) return null
            if (RE_LOCAL_PATH.containsMatchIn(s)) return null
            return when {
                RE_MAJSOUL_ID.containsMatchIn(s) || RE_MAJSOUL_URL.containsMatchIn(s) -> s to "작혼"
                RE_TENHOU_ID.containsMatchIn(s) || RE_TENHOU_URL.containsMatchIn(s) -> s to "천봉"
                RE_RIICHICITY_URL.containsMatchIn(s) ||
                    (RE_RIICHICITY_ID.matches(s) && s.any { it.isLetter() } && s.any { it.isDigit() }) -> s to "마작일번가"
                RE_HOLO_UUID.containsMatchIn(s) || RE_HOLO_URL.containsMatchIn(s) -> s to "홀로마작"
                else -> null
            }
        }

        private fun compactUrlPreview(url: String): String {
            val cleaned = url.trim().replace(Regex("^[^h]*?(?=https?://)", RegexOption.IGNORE_CASE), "")
            return if (cleaned.length <= 44) cleaned else "${cleaned.take(26)}…${cleaned.takeLast(14)}"
        }

        fun start(ctx: Context, fromForeground: Boolean = true): Boolean {
            if (!Settings.canDrawOverlays(ctx)) return false
            val i = Intent(ctx, FloatingBubbleService::class.java).apply {
                action = ACTION_START
            }
            return try {
                // When started while MainActivity is in foreground, startService() is allowed on
                // all API levels (26-35) and avoids Android's 5s ForegroundServiceDidNotStartInTimeException
                // process crash if an OEM blocks FGS promotion. onStartCommand still calls startForeground().
                if (fromForeground) {
                    ctx.startService(i)
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(i)
                } else {
                    ctx.startService(i)
                }
                isRunning = true
                true
            } catch (_: Throwable) {
                isRunning = false
                false
            }
        }

        fun stop(ctx: Context, byUser: Boolean = false) {
            if (!byUser) {
                isRunning = false
                try {
                    ctx.stopService(Intent(ctx, FloatingBubbleService::class.java))
                } catch (_: Throwable) {
                }
                return
            }
            if (!isRunning) return
            val i = Intent(ctx, FloatingBubbleService::class.java).apply {
                action = ACTION_STOP
                putExtra(EXTRA_BY_USER, true)
            }
            try {
                ctx.startService(i)
            } catch (_: Throwable) {
                isRunning = false
                try {
                    ctx.stopService(Intent(ctx, FloatingBubbleService::class.java))
                } catch (_: Throwable) {
                }
            }
        }

        private fun saveAppThemePref(ctx: Context, theme: String) {
            try {
                ctx.getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putString(KEY_APP_THEME, theme)
                    .apply()
            } catch (_: Throwable) {
            }
        }

        fun setTheme(ctx: Context, theme: String) {
            val normalized = if (theme == "light") "light" else "dark"
            saveAppThemePref(ctx, normalized)
            if (!isRunning) return
            val i = Intent(ctx, FloatingBubbleService::class.java).apply {
                action = ACTION_SET_THEME
                putExtra(EXTRA_THEME, normalized)
            }
            try {
                ctx.startService(i)
            } catch (_: Throwable) {
            }
        }

        fun updateStatus(
            ctx: Context,
            state: String,
            progress: Int,
            queueCount: Int,
            detail: String,
            doneLabel: String = "",
        ) {
            if (!isRunning) return
            val i = Intent(ctx, FloatingBubbleService::class.java).apply {
                action = ACTION_UPDATE_STATUS
                putExtra(EXTRA_STATE, state)
                putExtra(EXTRA_PROGRESS, progress)
                putExtra(EXTRA_QUEUE_COUNT, queueCount)
                putExtra(EXTRA_DETAIL, detail)
                putExtra(EXTRA_DONE_LABEL, doneLabel)
            }
            try {
                ctx.startService(i)
            } catch (_: Throwable) {
            }
        }
    }
}
