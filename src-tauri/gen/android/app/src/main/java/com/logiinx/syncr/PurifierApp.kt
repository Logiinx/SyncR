package com.logiinx.syncr

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat

// Settings → Air purifier → Mini remote: the two other ways to open it than its tile. "Its own app"
// installs the small "Purifier" app that comes inside SyncR's APK (the purifier/ project), or
// removes it: Android asks each time. "Its shortcut" shows PurifierShortcut in Android's list or not.
// Both are read from Android, never kept: the small app can be removed from the home screen too.
class PurifierApp(private val activity: Activity) {
  private val id = "com.logiinx.syncr.purifier" + if (BuildConfig.DEBUG) ".debug" else ""
  private val shortcut = ComponentName(activity.packageName, PurifierShortcut::class.java.name)
  private val manager get() = activity.packageManager

  val installed: Boolean
    get() = try {
      manager.getPackageInfo(id, 0)
      true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }

  var shortcutOn: Boolean
    get() = manager.getComponentEnabledSetting(shortcut) != PackageManager.COMPONENT_ENABLED_STATE_DISABLED
    set(on) {
      val state = if (on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
      manager.setComponentEnabledSetting(shortcut, state, PackageManager.DONT_KILL_APP)
    }

  // done(null): done, or the user said no to Android's question; done(message): it failed
  fun install(done: (String?) -> Unit) {
    val apk = activity.assets.open("purifier.apk").use { it.readBytes() }
    val installer = manager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
    params.setAppPackageName(id)
    params.setSize(apk.size.toLong())
    installer.openSession(installer.createSession(params)).use { session ->
      session.openWrite("purifier.apk", 0, apk.size.toLong()).use { output ->
        output.write(apk)
        session.fsync(output)
      }
      session.commit(whenAnswered(done).intentSender)
    }
  }

  fun remove(done: (String?) -> Unit) = manager.packageInstaller.uninstall(id, whenAnswered(done).intentSender)

  // Android's answers. Only Android can send them here (not exported)
  private fun whenAnswered(done: (String?) -> Unit): PendingIntent {
    val app = activity.applicationContext
    val action = "${app.packageName}.PURIFIER_APP_ANSWER"
    waiting?.let { app.unregisterReceiver(it) } // an earlier question closed without an answer
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, answer: Intent) {
        val status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
          IntentCompat.getParcelableExtra(answer, Intent.EXTRA_INTENT, Intent::class.java)?.let { activity.startActivity(it) }
          return
        }
        app.unregisterReceiver(this)
        waiting = null
        val fine = status == PackageInstaller.STATUS_SUCCESS || status == PackageInstaller.STATUS_FAILURE_ABORTED
        done(if (fine) null else "$status ${answer.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
      }
    }
    waiting = receiver
    ContextCompat.registerReceiver(app, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    // Mutable: Android adds its answer to it
    val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
    return PendingIntent.getBroadcast(app, 0, Intent(action).setPackage(app.packageName), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
  }

  private var waiting: BroadcastReceiver? = null
}
