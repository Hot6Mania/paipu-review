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
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

/**
 * Dedicated Foreground Service for downloading app APK updates reliably in the background.
 * Runs independently of MainActivity's lifecycle so minimizing or switching away from the app
 * never cancels or freezes the update download.
 */
class UpdateDownloadService : Service() {

    enum class State(val wire: String) {
        IDLE("idle"),
        DOWNLOADING("downloading"),
        READY("ready"),
        ERROR("error"),
    }

    interface Listener {
        fun onProgress(version: String, pct: Int)
        fun onReady(version: String, apkFile: File)
        fun onError(version: String, message: String)
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var downloadJob: Job? = null
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val apkUrl = intent?.getStringExtra(EXTRA_APK_URL)?.trim().orEmpty()
        val version = intent?.getStringExtra(EXTRA_VERSION)?.trim().orEmpty()

        // Always enter foreground promptly after startForegroundService() to satisfy Android O+ rules.
        val initialDetail = if (state == State.DOWNLOADING && activeVersion == version && activeProgress > 0) {
            "다운로드 중… ${activeProgress}%"
        } else {
            "백그라운드에서 새 버전을 내려받는 중…"
        }
        val initialNotif = buildProgressNotification(
            version = if (version.isNotEmpty()) version else activeVersion,
            detail = initialDetail,
            progress = if (state == State.DOWNLOADING && activeVersion == version) activeProgress else 0,
        )
        startForegroundCompat(initialNotif)

        if (!SelfUpdater.isTrustedApkUrl(apkUrl, version)) {
            if (downloadJob?.isActive != true) {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
            }
            return START_NOT_STICKY
        }

        // If already downloading this exact version, keep the single download alive and sync UI
        if (downloadJob?.isActive == true) {
            if (activeVersion == version) listener?.onProgress(version, activeProgress)
            else listener?.onError(version, "다른 버전을 다운로드 중입니다.")
            return START_NOT_STICKY
        }

        // Only reuse the release record whose bytes passed verification.
        val cachedApk = getReadyApkFile()
        if (activeVersion == version && cachedApk != null) {
            activeProgress = 100
            stopForeground(STOP_FOREGROUND_REMOVE)
            handleDownloadReady(version, cachedApk)
            stopSelf()
            return START_NOT_STICKY
        }

        downloadJob?.cancel()
        state = State.DOWNLOADING
        activeVersion = version
        readyApk = null
        activeProgress = 0
        activeError = ""
        pendingAutoInstall = false
        clearDoneNotification(applicationContext)
        acquireWakeLock()

        downloadJob = serviceScope.launch {
            var lastNotifMs = 0L
            try {
                val verified = SelfUpdater.downloadApk(applicationContext, apkUrl, version) { pct ->
                    activeProgress = pct
                    listener?.onProgress(version, pct)
                    val now = SystemClock.elapsedRealtime()
                    if (pct == 0 || pct == 100 || now - lastNotifMs >= 350L) {
                        lastNotifMs = now
                        updateProgressNotification(version, "다운로드 중… ${pct}%", pct)
                    }
                }
                val apkFile = verified.file
                readyApk = verified
                activeProgress = 100
                activeError = ""
                state = State.READY
                releaseWakeLock()
                try {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } catch (_: Throwable) {
                }
                stopSelf()
                // Notify listener AFTER stopSelf() has been issued so the FGS is torn down
                // cleanly before PackageInstaller stages/installs the update.
                Handler(Looper.getMainLooper()).postDelayed({
                    handleDownloadReady(version, apkFile)
                }, 120L)
            } catch (t: Throwable) {
                val msg = "업데이트 다운로드 또는 무결성 확인에 실패했습니다."
                state = State.ERROR
                activeError = msg
                pendingAutoInstall = false
                releaseWakeLock()
                try {
                    stopForeground(STOP_FOREGROUND_REMOVE)
                } catch (_: Throwable) {
                }
                if (!isAppForeground) {
                    notifyError(version, msg)
                }
                listener?.onError(version, msg)
                stopSelf()
            }
        }

        return START_NOT_STICKY
    }

    override fun onDestroy() {
        releaseWakeLock()
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun startForegroundCompat(notif: Notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIF_PROGRESS_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIF_PROGRESS_ID, notif)
            }
        } catch (_: Throwable) {
        }
    }

    private fun handleDownloadReady(version: String, apkFile: File) {
        if (!isAppForeground || listener == null) {
            pendingAutoInstall = true
            notifyReady(applicationContext, version, apkFile)
        } else {
            pendingAutoInstall = false
            clearDoneNotification(applicationContext)
        }
        listener?.onReady(version, apkFile)
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "paipu-review:app-updater").apply {
            setReferenceCounted(false)
            acquire(15 * 60 * 1000L)
        }
    }

    private fun releaseWakeLock() {
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
    }

    private fun ensureChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val progCh = NotificationChannel(
                CHANNEL_PROGRESS,
                "앱 업데이트 다운로드",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "백그라운드에서 앱 업데이트를 다운로드하는 진행 상태"
            }
            val doneCh = NotificationChannel(
                CHANNEL_DONE,
                "앱 업데이트 설치 안내",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "앱 업데이트 다운로드 완료 및 설치 안내 알림"
            }
            nm.createNotificationChannel(progCh)
            nm.createNotificationChannel(doneCh)
        }
    }

    private fun buildProgressNotification(version: String, detail: String, progress: Int): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            10,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val title = if (version.isNotEmpty()) "앱 업데이트 다운로드 (v$version)" else "앱 업데이트 다운로드"
        return NotificationCompat.Builder(this, CHANNEL_PROGRESS)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(detail)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(pi)
            .setProgress(100, progress.coerceIn(0, 100), progress <= 0)
            .build()
    }

    private fun updateProgressNotification(version: String, detail: String, progress: Int) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_PROGRESS_ID, buildProgressNotification(version, detail, progress))
    }

    private fun notifyError(version: String, errorMsg: String) {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            this,
            12,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notif = NotificationCompat.Builder(this, CHANNEL_DONE)
            .setSmallIcon(android.R.drawable.stat_notify_error)
            .setContentTitle("업데이트 다운로드 실패 (v$version)")
            .setContentText(errorMsg.ifBlank { "앱을 열어 다시 시도해 주세요." })
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIF_DONE_ID, notif)
    }

    companion object {
        private const val CHANNEL_PROGRESS = "paipu_update_progress"
        private const val CHANNEL_DONE = "paipu_update_done"
        private const val NOTIF_PROGRESS_ID = 4301
        private const val NOTIF_DONE_ID = 4302

        const val ACTION_START_DOWNLOAD = "dev.paipureview.app.UPDATE_DOWNLOAD_START"
        const val ACTION_INSTALL_UPDATE = "dev.paipureview.app.UPDATE_INSTALL_READY"
        const val EXTRA_APK_URL = "apk_url"
        const val EXTRA_VERSION = "version"
        const val EXTRA_APK_PATH = "apk_path"

        @Volatile
        var state: State = State.IDLE

        @Volatile
        var activeVersion: String = ""

        @Volatile
        var activeProgress: Int = 0

        @Volatile
        var activeError: String = ""

        @Volatile
        private var readyApk: SelfUpdater.VerifiedApk? = null

        @Volatile
        var pendingAutoInstall: Boolean = false

        @Volatile
        var isAppForeground: Boolean = true

        @Volatile
        var listener: Listener? = null

        fun start(ctx: Context, apkUrl: String, version: String) {
            val i = Intent(ctx, UpdateDownloadService::class.java).apply {
                action = ACTION_START_DOWNLOAD
                putExtra(EXTRA_APK_URL, apkUrl)
                putExtra(EXTRA_VERSION, version)
            }
            try {
                // Prefer startService when the activity is already in foreground so Android does
                // not arm the 5s ForegroundServiceDidNotStartInTimeException kill timer.
                if (isAppForeground) {
                    ctx.startService(i)
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    ctx.startForegroundService(i)
                } else {
                    ctx.startService(i)
                }
            } catch (_: Throwable) {
            }
        }

        fun getReadyApkFile(): File? {
            val apk = readyApk ?: return null
            if (state != State.READY || !apk.file.isFile || apk.file.length() != apk.size) return null
            return apk.file
        }

        // Called on Dispatchers.IO immediately before requesting an install.
        fun verifyReadyFile(file: File): Boolean {
            val apk = readyApk ?: return false
            if (state != State.READY || apk.file != file) return false
            val valid = try {
                SelfUpdater.verifyFile(file, apk.size, apk.digest)
            } catch (_: Exception) { false }
            if (!valid && readyApk === apk && state == State.READY) {
                readyApk = null
                activeError = "APK 무결성 확인 실패"
                state = State.ERROR
            }
            return valid && readyApk === apk && state == State.READY
        }

        fun consumePendingInstall(ctx: Context): File? {
            if (!pendingAutoInstall) return null
            pendingAutoInstall = false
            clearDoneNotification(ctx)
            return getReadyApkFile()
        }

        fun notifyReady(ctx: Context, version: String, apkFile: File) {
            val installActionIntent = Intent(ctx, MainActivity::class.java).apply {
                action = ACTION_INSTALL_UPDATE
                putExtra(EXTRA_APK_PATH, apkFile.absolutePath)
                putExtra(EXTRA_VERSION, version)
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            }
            val pi = PendingIntent.getActivity(
                ctx,
                11,
                installActionIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notif = NotificationCompat.Builder(ctx, CHANNEL_DONE)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("업데이트 준비 완료 (v$version)")
                .setContentText("탭하여 새 버전을 설치하세요.")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.notify(NOTIF_DONE_ID, notif)
        }

        fun ensurePendingInstallNotified(ctx: Context, version: String, apkFile: File) {
            if (!pendingAutoInstall) {
                pendingAutoInstall = true
                notifyReady(ctx, version, apkFile)
            }
        }

        fun clearDoneNotification(ctx: Context) {
            try {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.cancel(NOTIF_DONE_ID)
            } catch (_: Throwable) {
            }
        }

        fun getStateJson(): String {
            val readyFile = getReadyApkFile()
            val effectiveState = if (state == State.READY && readyFile == null) State.IDLE else state
            return JSONObject()
                .put("state", effectiveState.wire)
                .put("version", activeVersion)
                .put("progress", activeProgress)
                .put("error", activeError)
                .put("ready", readyFile != null && effectiveState == State.READY)
                .toString()
        }
    }
}
