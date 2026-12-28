package dev.paipureview.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.widget.Toast
import androidx.core.app.NotificationCompat

/**
 * Receives status callbacks from Android's official [PackageInstaller.Session] API and
 * `ACTION_MY_PACKAGE_REPLACED` after self-update finishes.
 * - Hands `STATUS_PENDING_USER_ACTION` directly to the foreground [MainActivity] so the
 *   system installer opens cleanly and [MainActivity] exits before APK replacement.
 * - On completion (`STATUS_SUCCESS` / `MY_PACKAGE_REPLACED`), shows a clear "업데이트 완료"
 *   toast + notification and attempts to relaunch the updated app automatically.
 */
class InstallResultReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent == null) return
        if (intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            clearInstallingNotification(context)
            SelfUpdater.clearActiveInstallTracking()
            SelfUpdater.cleanupOldApks(context)
            UpdateDownloadService.pendingAutoInstall = false
            UpdateDownloadService.clearDoneNotification(context)
            SelfUpdater.consumeSelfUpdatePending(context)
            notifyUpdateComplete(context)
            return
        }

        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val sessionId = intent.getIntExtra(
            PackageInstaller.EXTRA_SESSION_ID,
            intent.getIntExtra("paipu_install_session_id", -1),
        )
        val attempt = intent.getIntExtra("paipu_install_attempt", SelfUpdater.activeInstallAttempt)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    showInstallingNotification(context)
                    val launchedFromActivity = MainActivity.launchSystemInstallerFromActivity(confirmIntent, sessionId)
                    if (!launchedFromActivity) {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                        try {
                            context.startActivity(confirmIntent)
                        } catch (_: Throwable) {
                            clearInstallingNotification(context)
                            SelfUpdater.clearActiveInstallTracking()
                            Toast.makeText(
                                context,
                                "설치 확인 창을 열지 못했습니다. 다시 시도해 주세요.",
                                Toast.LENGTH_SHORT,
                            ).show()
                        }
                    }
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                clearInstallingNotification(context)
                SelfUpdater.clearActiveInstallTracking()
                UpdateDownloadService.pendingAutoInstall = false
                UpdateDownloadService.clearDoneNotification(context)
                SelfUpdater.cleanupOldApks(context)
                if (SelfUpdater.consumeSelfUpdatePending(context)) {
                    notifyUpdateComplete(context)
                }
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                clearInstallingNotification(context)
                SelfUpdater.activeInstallUserAborted = true
                SelfUpdater.clearActiveInstallTracking()
                SelfUpdater.consumeSelfUpdatePending(context)
            }
            else -> {
                clearInstallingNotification(context)
                // If attempt #1 failed at OS level (not user-aborted), auto-retry attempt #2 immediately
                // so the user never has to manually reopen and tap update a second time.
                val retryFile = SelfUpdater.activeInstallApkFile
                if (attempt == 1 && retryFile != null && retryFile.isFile && MainActivity.triggerAutoRetryInstall(retryFile)) {
                    return
                }
                SelfUpdater.clearActiveInstallTracking()
                SelfUpdater.consumeSelfUpdatePending(context)
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                Toast.makeText(
                    context,
                    if (!msg.isNullOrBlank()) "업데이트 설치 실패: $msg" else "업데이트 설치에 실패했습니다. 다시 시도해 주세요.",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }

    private fun showInstallingNotification(context: Context) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    CHANNEL_COMPLETE,
                    "앱 업데이트 완료 안내",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "앱 업데이트 설치 진행 및 완료 안내 알림"
                }
                nm.createNotificationChannel(ch)
            }
            // Never use setOngoing(true) without timeout — auto-expire after 25s so an OEM
            // PackageInstaller hiccup can never leave an infinite spinner stuck in the status bar.
            val notif = NotificationCompat.Builder(context.applicationContext, CHANNEL_COMPLETE)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("paipu-review 업데이트 진행 중")
                .setContentText("설치 창에서 업데이트를 확인해 주세요.")
                .setOngoing(false)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .setTimeoutAfter(25_000L)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build()
            nm.notify(NOTIF_INSTALLING_ID, notif)
        } catch (_: Throwable) {
        }
    }

    private fun notifyUpdateComplete(context: Context) {
        val now = System.currentTimeMillis()
        if (now - lastCompleteNotifyMs < 15_000L) return
        // If the user is already inside this updated version (delayed MY_PACKAGE_REPLACED broadcast),
        // never pop a late toast/notification or restart MainActivity mid-session!
        if (MainActivity.isForegroundActivityActive || !SelfUpdater.tryClaimCompleteAnnouncement(context)) {
            clearCompleteNotification(context)
            return
        }
        lastCompleteNotifyMs = now
        val ver = BuildConfig.VERSION_NAME
        try {
            Toast.makeText(
                context.applicationContext,
                "v$ver 업데이트가 완료되었습니다.",
                Toast.LENGTH_LONG,
            ).show()
        } catch (_: Throwable) {
        }

        val openIntent = Intent(context.applicationContext, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
            addCategory(Intent.CATEGORY_LAUNCHER)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }

        // Post a heads-up completion notification with an explicit "열기" button.
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    CHANNEL_COMPLETE,
                    "앱 업데이트 완료 안내",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "앱 업데이트 설치 진행 및 완료 안내 알림"
                }
                nm.createNotificationChannel(ch)
            }
            val pi = PendingIntent.getActivity(
                context.applicationContext,
                4303,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val notif = NotificationCompat.Builder(context.applicationContext, CHANNEL_COMPLETE)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("v$ver 업데이트가 완료되었습니다")
                .setContentText("탭하여 새 버전의 paipu-review를 열 수 있습니다.")
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .addAction(0, "열기", pi)
                .build()
            nm.notify(NOTIF_COMPLETE_ID, notif)
        } catch (_: Throwable) {
        }

        // Attempt direct auto-relaunch (succeeds automatically when overlay permission is granted).
        try {
            context.applicationContext.startActivity(openIntent)
        } catch (_: Throwable) {
        }
    }

    companion object {
        private const val CHANNEL_COMPLETE = "paipu_update_done"
        const val NOTIF_INSTALLING_ID = 4304
        const val NOTIF_COMPLETE_ID = 4303

        @Volatile
        private var lastCompleteNotifyMs: Long = 0L

        fun clearInstallingNotification(ctx: Context) {
            try {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.cancel(NOTIF_INSTALLING_ID)
            } catch (_: Throwable) {
            }
        }

        fun clearCompleteNotification(ctx: Context) {
            try {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.cancel(NOTIF_INSTALLING_ID)
                nm.cancel(NOTIF_COMPLETE_ID)
            } catch (_: Throwable) {
            }
        }
    }
}
