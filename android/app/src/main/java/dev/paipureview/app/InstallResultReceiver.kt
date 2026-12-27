package dev.paipureview.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.widget.Toast

/**
 * Receives status callbacks from Android's official [PackageInstaller.Session] API.
 * Hands `STATUS_PENDING_USER_ACTION` directly to the foreground [MainActivity] so the
 * system installer opens cleanly without Android 14+ BAL restrictions and [MainActivity]
 * can cleanly exit/release WebView before the OS replaces the running APK.
 */
class InstallResultReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent == null) return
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
            }
            PackageInstaller.STATUS_FAILURE_ABORTED -> {
                // User cancelled installation; no error toast needed.
            }
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                Toast.makeText(
                    context,
                    if (!msg.isNullOrBlank()) "업데이트 설치 실패: $msg" else "업데이트 설치에 실패했습니다. 다시 시도해 주세요.",
                    Toast.LENGTH_LONG,
                ).show()
            }
        }
    }
}
