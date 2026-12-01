package com.logiinx.syncr

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.util.Log
import androidx.core.content.FileProvider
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
// SyncR's GitHub releases and hands it to Android's own "Update this app?" screen. Android only
// installs it if it's signed with the same key as the installed app, so a wrong file can't
// replace SyncR. The first time, Android needs "Install unknown apps" allowed for SyncR.
// Errors are short codes that updater.ts turns into translated text.

private class DownloadError(code: String) : Exception(code)

@InvokeArg
class InstallArgs {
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
  }

  // How much of the download is done (total 0 = size unknown)
  @Command
  fun progress(invoke: Invoke) {
    invoke.resolve(JSObject().put("received", received).put("total", total))
  }

  // Downloads the APK, then opens Android's install screen. Answers once that screen is shown:
  // if the user says yes, Android closes SyncR and installs it
  @Command
  fun install(invoke: Invoke) {
    val url = invoke.parseArgs(InstallArgs::class.java).url
    if (allowed.none { url.startsWith(it) }) {
      invoke.reject("not-syncr")
      return
    }
    received = 0
    total = 0
    thread {
      try {
        val file = File(folder().apply { mkdirs() }, "SyncR.apk")
        download(url, file)
        checkApk(file)
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        val intent = Intent(Intent.ACTION_VIEW)
          .setDataAndType(uri, "application/vnd.android.package-archive")
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.runOnUiThread {
          try {
            activity.startActivity(intent)
            invoke.resolve()
          } catch (error: Exception) {
            Log.w("SyncR", "Update: no installer", error)
            invoke.reject("no-installer")
          }
        }
      } catch (error: Exception) {
        Log.w("SyncR", "Update download failed", error)
        invoke.reject((error as? DownloadError)?.message ?: "no-connection")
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
