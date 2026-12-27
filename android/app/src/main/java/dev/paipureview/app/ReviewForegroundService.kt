package dev.paipureview.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

/**
 * Foreground Service keeping local AI review (native Rust Prism/PxR or C++ Miai)
 * running at full speed in the background even when the screen turns off or user switches apps.
 */
class ReviewForegroundService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == ACTION_STOP) {
            // If launched via startForegroundService by mistake, satisfy foreground requirement safely before stopping.
            try {
                if (!isRunning) {
                    startForegroundCompat(buildNotificationStatic(this, "AI 복기 정리 중", "", 0, 0))
                }
            } catch (_: Throwable) {
            }
            isRunning = false
            releaseWakeLock()
            try {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } catch (_: Throwable) {
            }
            stopSelf()
            return START_NOT_STICKY
        }

        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "AI 복기 진행 중"
        val detail = intent?.getStringExtra(EXTRA_DETAIL) ?: "백그라운드에서 안전하게 분석하고 있습니다."
        val progress = intent?.getIntExtra(EXTRA_PROGRESS, 0) ?: 0
        val max = intent?.getIntExtra(EXTRA_MAX, 0) ?: 0

        val notif = buildNotificationStatic(this, title, detail, progress, max)
        val entered = startForegroundCompat(notif)
        if (!entered) {
            isRunning = false
            releaseWakeLock()
            stopSelf()
            return START_NOT_STICKY
        }
        isRunning = true
        acquireWakeLock()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        releaseWakeLock()
        super.onDestroy()
    }

    private fun startForegroundCompat(notif: Notification): Boolean {
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIF_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIF_ID, notif)
            }
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "paipu-review:ai-worker").apply {
                setReferenceCounted(false)
                acquire(30 * 60 * 1000L) // max 30 min safety timeout
            }
        } catch (_: Throwable) {
            wakeLock = null
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    companion object {
        private const val CHANNEL_ID = "paipu_review_bg"
        private const val DONE_CHANNEL_ID = "paipu_review_done"
        private const val NOTIF_ID = 4201
        private const val DONE_NOTIF_ID = 4202
        const val ACTION_START = "dev.paipureview.app.BG_START"
        const val ACTION_STOP = "dev.paipureview.app.BG_STOP"
        const val EXTRA_TITLE = "title"
        const val EXTRA_DETAIL = "detail"
        const val EXTRA_PROGRESS = "progress"
        const val EXTRA_MAX = "max"

        @Volatile
        var isRunning: Boolean = false

        private fun ensureChannel(ctx: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                try {
                    val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                    val bgCh = NotificationChannel(
                        CHANNEL_ID,
                        "AI 패보 복기 진행",
                        NotificationManager.IMPORTANCE_LOW,
                    ).apply {
                        description = "백그라운드 마작 AI 패보 복기 진행 상태"
                    }
                    val doneCh = NotificationChannel(
                        DONE_CHANNEL_ID,
                        "AI 복기 완료 알림",
                        NotificationManager.IMPORTANCE_DEFAULT,
                    ).apply {
                        description = "백그라운드에서 AI 복기가 완료되었을 때 알림"
                    }
                    nm.createNotificationChannel(bgCh)
                    nm.createNotificationChannel(doneCh)
                } catch (_: Throwable) {
                }
            }
        }

        private fun buildNotificationStatic(
            ctx: Context,
            title: String,
            detail: String,
            progress: Int,
            max: Int,
        ): Notification {
            val openIntent = Intent(ctx, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                ctx,
                0,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            return NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText(detail)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(pi)
                .setProgress(max, progress, max <= 0)
                .build()
        }

        private fun buildCompleteNotificationStatic(ctx: Context, title: String, detail: String): Notification {
            val openIntent = Intent(ctx, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val pi = PendingIntent.getActivity(
                ctx,
                1,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            return NotificationCompat.Builder(ctx, DONE_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText(detail)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
        }

        fun start(ctx: Context, title: String, detail: String, fromForeground: Boolean = true) {
            ensureChannel(ctx)
            if (isRunning) {
                update(ctx, title, detail, 0, 0)
                return
            }
            val i = Intent(ctx, ReviewForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
            }
            try {
                if (fromForeground) {
                    ctx.startService(i)
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(i)
                } else {
                    ctx.startService(i)
                }
            } catch (_: Throwable) {
                // On Android 12+ background starts (e.g. Floating Bubble queue), never crash the app.
            }
        }

        fun update(ctx: Context, title: String, detail: String, progress: Int, max: Int) {
            if (!isRunning) return
            try {
                ensureChannel(ctx)
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                nm.notify(NOTIF_ID, buildNotificationStatic(ctx, title, detail, progress, max))
            } catch (_: Throwable) {
            }
        }

        fun stop(ctx: Context) {
            if (!isRunning) return
            isRunning = false
            try {
                ctx.stopService(Intent(ctx, ReviewForegroundService::class.java))
            } catch (_: Throwable) {
            }
            try {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                nm?.cancel(NOTIF_ID)
            } catch (_: Throwable) {
            }
        }

        fun notifyComplete(ctx: Context, title: String, detail: String) {
            stop(ctx)
            try {
                ensureChannel(ctx)
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                nm.notify(DONE_NOTIF_ID, buildCompleteNotificationStatic(ctx, title, detail))
            } catch (_: Throwable) {
            }
        }
    }
}
