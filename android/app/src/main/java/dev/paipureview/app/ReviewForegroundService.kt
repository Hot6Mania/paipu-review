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
 * Foreground Service keeping local AI review (native Rust Prism/PxR or WebView Miai)
 * running at full speed in the background even when the screen turns off or user switches apps.
 */
class ReviewForegroundService : Service() {

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_COMPLETE -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: "AI 복기 완료"
                val detail = intent.getStringExtra(EXTRA_DETAIL) ?: "탭하여 복기 결과를 확인하세요."
                releaseWakeLock()
                stopForeground(STOP_FOREGROUND_REMOVE)
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(DONE_NOTIF_ID, buildCompleteNotification(title, detail))
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: "AI 복기 진행 중"
                val detail = intent.getStringExtra(EXTRA_DETAIL) ?: ""
                val progress = intent.getIntExtra(EXTRA_PROGRESS, 0)
                val max = intent.getIntExtra(EXTRA_MAX, 0)
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIF_ID, buildNotification(title, detail, progress, max))
                return START_STICKY
            }
            else -> {
                val title = intent?.getStringExtra(EXTRA_TITLE) ?: "AI 복기 진행 중"
                val detail = intent?.getStringExtra(EXTRA_DETAIL) ?: "백그라운드에서 안전하게 분석하고 있습니다."
                acquireWakeLock()
                val notif = buildNotification(title, detail, 0, 0)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIF_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                    )
                } else {
                    startForeground(NOTIF_ID, notif)
                }
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        releaseWakeLock()
        super.onDestroy()
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "paipu-review:ai-worker").apply {
            setReferenceCounted(false)
            acquire(30 * 60 * 1000L) // max 30 min safety timeout
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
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
        }
    }

    private fun buildNotification(title: String, detail: String, progress: Int, max: Int): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(title)
            .setContentText(detail)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .setProgress(max, progress, max <= 0)
            .build()
    }

    private fun buildCompleteNotification(title: String, detail: String): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            1,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, DONE_CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(title)
            .setContentText(detail)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "paipu_review_bg"
        private const val DONE_CHANNEL_ID = "paipu_review_done"
        private const val NOTIF_ID = 4201
        private const val DONE_NOTIF_ID = 4202
        const val ACTION_START = "dev.paipureview.app.BG_START"
        const val ACTION_UPDATE = "dev.paipureview.app.BG_UPDATE"
        const val ACTION_STOP = "dev.paipureview.app.BG_STOP"
        const val ACTION_COMPLETE = "dev.paipureview.app.BG_COMPLETE"
        const val EXTRA_TITLE = "title"
        const val EXTRA_DETAIL = "detail"
        const val EXTRA_PROGRESS = "progress"
        const val EXTRA_MAX = "max"

        fun start(ctx: Context, title: String, detail: String) {
            val i = Intent(ctx, ReviewForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(i)
            } else {
                ctx.startService(i)
            }
        }

        fun update(ctx: Context, title: String, detail: String, progress: Int, max: Int) {
            val i = Intent(ctx, ReviewForegroundService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
                putExtra(EXTRA_PROGRESS, progress)
                putExtra(EXTRA_MAX, max)
            }
            ctx.startService(i)
        }

        fun stop(ctx: Context) {
            val i = Intent(ctx, ReviewForegroundService::class.java).apply {
                action = ACTION_STOP
            }
            ctx.startService(i)
        }

        fun notifyComplete(ctx: Context, title: String, detail: String) {
            val i = Intent(ctx, ReviewForegroundService::class.java).apply {
                action = ACTION_COMPLETE
                putExtra(EXTRA_TITLE, title)
                putExtra(EXTRA_DETAIL, detail)
            }
            ctx.startService(i)
        }
    }
}
