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
            SelfUpdater.cleanupOldApks(context)
            UpdateDownloadService.pendingAutoInstall = false
            UpdateDownloadService.clearDoneNotification(context)
            if (SelfUpdater.consumeSelfUpdatePending(context)) {
                notifyAndReopenAfterUpdate(context)
            }
            return
        }

        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmIntent != null) {
                    val launchedFromActivity = MainActivity.launchSystemInstallerFromActivity(confirmIntent)
                    if (!launchedFromActivity) {
                        confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                        try {
                            context.startActivity(confirmIntent)
                        } catch (_: Throwable) {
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
                UpdateDownloadService.pendingAutoInstall = false
                UpdateDownloadService.clearDoneNotification(context)
                SelfUpdater.cleanupOldApks(context)
                if (SelfUpdater.consumeSelfUpdatePending(context)) {
                    notifyAndReopenAfterUpdate(context)
                }
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                SelfUpdater.consumeSelfUpdatePending(context)
            }
            else -> {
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

    private fun notifyAndReopenAfterUpdate(context: Context) {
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

        // Post a high-priority completion notification so even if Android 14+ restricts background
        // auto-relaunch on some OEMs, the user immediately sees "업데이트 완료 · 탭하여 열기".
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val ch = NotificationChannel(
                    CHANNEL_COMPLETE,
                    "앱 업데이트 완료 안내",
                    NotificationManager.IMPORTANCE_HIGH,
                ).apply {
                    description = "앱 업데이트 설치가 완료되었을 때 표시되는 알림"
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
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build()
            nm.notify(NOTIF_COMPLETE_ID, notif)
        } catch (_: Throwable) {
        }

        // Also attempt to reopen the updated app directly.
        try {
            context.applicationContext.startActivity(openIntent)
        } catch (_: Throwable) {
        }
    }

    companion object {
        private const val CHANNEL_COMPLETE = "paipu_update_done"
        const val NOTIF_COMPLETE_ID = 4303

        fun clearCompleteNotification(ctx: Context) {
            try {
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.cancel(NOTIF_COMPLETE_ID)
            } catch (_: Throwable) {
            }
        }
    }
}
