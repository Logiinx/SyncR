package com.logiinx.syncr

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.content.pm.PackageInfoCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

// The phone's updater (updater.ts; the Tauri updater has no Android): downloads the new APK from
// SyncR's GitHub releases and gives it to Android. Android 12+ lets an app update itself without
// asking; older ones, or when Android wants to ask anyway, show its own "Update this app?" screen.
// Android only installs it if it's signed with the same key as the installed app, so a wrong file
// can't replace SyncR. The first time, Android needs "Install unknown apps" allowed for SyncR.
// SyncR on screen meanwhile: Android 17 shows its small "updating" picture and reopens it by itself.
// Errors are short codes that updater.ts turns into translated text.

private class DownloadError(code: String) : Exception(code)

@InvokeArg
class DownloadArgs {
  lateinit var url: String
}

@InvokeArg
class PermissionArgs {
  var open: Boolean = false
}

@TauriPlugin
class UpdaterPlugin(private val activity: Activity) : Plugin(activity) {
  // Only SyncR's own releases (the test app may also take one from the PC's dev server)
  private val allowed = listOf("https://github.com/Logiinx/SyncR/releases/download/") +
    if (BuildConfig.DEBUG) listOf("http://localhost:5173/") else listOf()

  private fun folder() = File(activity.cacheDir, "updates")
  private fun apk() = File(folder(), "SyncR.apk")
  private var waitingToAsk: Intent? = null // Android's question, for when SyncR is back on screen

  @Volatile private var received = 0L
  @Volatile private var total = 0L
  private var waitingForSettings: Invoke? = null

  // An APK left from an update (installed, or turned down) is no use anymore
  override fun load(webView: android.webkit.WebView) {
    super.load(webView)
    thread { folder().deleteRecursively() }
  }

  private fun canInstall() = activity.packageManager.canRequestPackageInstalls()

  // Is "Install unknown apps" allowed? With open: shows Android's switch for SyncR first, and
  // answers once the user comes back
  @Command
  fun permission(invoke: Invoke) {
    val args = invoke.parseArgs(PermissionArgs::class.java)
    if (!args.open || canInstall()) {
      invoke.resolve(JSObject().put("allowed", canInstall()))
      return
    }
    waitingForSettings?.resolve(JSObject().put("allowed", false))
    waitingForSettings = invoke
    activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
  }

  override fun onResume() {
    super.onResume()
    waitingForSettings?.let {
      waitingForSettings = null
      it.resolve(JSObject().put("allowed", canInstall()))
    }
    waitingToAsk?.let {
      waitingToAsk = null
      activity.startActivity(it)
    }
  }

  // How much of the download is done (total 0 = size unknown)
  @Command
  fun progress(invoke: Invoke) {
    invoke.resolve(JSObject().put("received", received).put("total", total))
  }

  // Downloads the APK. Apart from the install, so the page can save what was typed meanwhile
  @Command
  fun download(invoke: Invoke) {
    val url = invoke.parseArgs(DownloadArgs::class.java).url
    if (allowed.none { url.startsWith(it) }) {
      invoke.reject("not-syncr")
      return
    }
    received = 0
    total = 0
    thread {
      try {
        folder().mkdirs()
        download(url, apk())
        checkApk(apk())
        invoke.resolve()
      } catch (error: Exception) {
        Log.w("SyncR", "Update download failed", error)
        invoke.reject((error as? DownloadError)?.message ?: "no-connection")
      }
    }
  }

  // Installs the downloaded APK. When it works SyncR is closed at once, so this never answers; it
  // does when the user says no to Android's question, or once its older install screen is shown
  @Command
  fun install(invoke: Invoke) {
    if (Build.VERSION.SDK_INT < 31) return openInstaller(invoke)
    thread {
      try {
        installHere(invoke)
      } catch (error: Exception) {
        Log.w("SyncR", "Update: Android's screen instead", error)
        openInstaller(invoke)
      }
    }
  }

  @RequiresApi(31)
  private fun installHere(invoke: Invoke) {
    val installer = activity.packageManager.packageInstaller
    installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } } // left by a failed try
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(activity.packageName)
      setSize(apk().length())
      setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
    }
    installer.openSession(installer.createSession(params)).use { session ->
      session.openWrite("SyncR.apk", 0, apk().length()).use { output ->
        apk().inputStream().use { it.copyTo(output) }
        session.fsync(output)
      }
      session.commit(whenAnswered(invoke).intentSender)
    }
  }

  // Android's answers about the install. Only Android can send them here (not exported)
  @RequiresApi(31)
  private fun whenAnswered(invoke: Invoke): PendingIntent {
    val app = activity.applicationContext
    val action = "${app.packageName}.UPDATE_ANSWER"
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, answer: Intent) {
        val status = answer.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
          val question = IntentCompat.getParcelableExtra(answer, Intent.EXTRA_INTENT, Intent::class.java) ?: return
          // Not on screen: Android would refuse to show it, so it waits for SyncR to come back
          if (MainActivity.onScreen) activity.startActivity(question) else waitingToAsk = question
          return
        }
        app.unregisterReceiver(this)
        if (status == PackageInstaller.STATUS_SUCCESS || status == PackageInstaller.STATUS_FAILURE_ABORTED) return invoke.resolve()
        Log.w("SyncR", "Update: refused ($status), Android's screen instead: ${answer.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)}")
        openInstaller(invoke)
      }
    }
    ContextCompat.registerReceiver(app, receiver, IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED)
    // Mutable: Android adds its answer to it
    return PendingIntent.getBroadcast(app, 0, Intent(action).setPackage(app.packageName), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
  }

  // Android's own install screen, for the downloaded APK
  private fun openInstaller(invoke: Invoke) {
    activity.runOnUiThread {
      try {
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk())
        activity.startActivity(
          Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
        )
        invoke.resolve()
      } catch (error: Exception) {
        Log.w("SyncR", "Update: no installer", error)
        invoke.reject("no-installer")
      }
    }
  }

  // A newer SyncR, or Android's installer would only show its own error (a page instead of an
  // APK, another app, an older version). The signature is Android's own check, at install.
  private fun checkApk(file: File) {
    val manager = activity.packageManager
    val found = manager.getPackageArchiveInfo(file.path, 0)
    val installed = manager.getPackageInfo(activity.packageName, 0)
    if (found == null || found.packageName != activity.packageName || PackageInfoCompat.getLongVersionCode(found) <= PackageInfoCompat.getLongVersionCode(installed)) {
      throw DownloadError("not-an-update")
    }
  }

  // GitHub sends the file from another address (a redirect, followed here: https to https)
  private fun download(url: String, file: File) {
    val connection = URL(url).openConnection() as HttpURLConnection
    connection.connectTimeout = 15_000
    connection.readTimeout = 30_000
    try {
      if (connection.responseCode != 200) throw DownloadError("download-failed ${connection.responseCode}")
      total = connection.contentLengthLong.coerceAtLeast(0)
      connection.inputStream.use { input ->
        file.outputStream().use { output ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            output.write(buffer, 0, count)
            received += count
          }
        }
      }
      if (total > 0 && received != total) throw DownloadError("download-cut")
    } finally {
      connection.disconnect()
    }
  }
}
