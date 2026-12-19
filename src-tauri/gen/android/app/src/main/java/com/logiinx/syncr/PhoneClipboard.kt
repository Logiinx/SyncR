package com.logiinx.syncr

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

// Copied text from the PC (phone_clipboard.rs, through link_android.rs, which calls `arrived` by
// name). Text goes straight into the clipboard (Android shows its own "copied" bubble). A link
// (the whole text one web address) opens in the browser when SyncR is on screen; otherwise
// Android forbids that, so a notification "Link from <PC>" opens it when tapped. Notifications
// not allowed: the link goes into the clipboard instead, so it isn't lost.
// Sending (Share, the tile) goes through PhoneLink.sendText.
object PhoneClipboard {
  private const val CHANNEL = "links"
  private val main = Handler(Looper.getMainLooper())

  // Called by Rust on the link's thread: hands over to Android's main thread and returns at once
  @JvmStatic
  fun arrived(context: Context, text: String, link: Boolean) {
    main.post {
      try {
        when {
          !link -> copy(context, text)
          MainActivity.onScreen -> open(context, text)
          alertsAllowed(context) -> announce(context, text)
          else -> copy(context, text)
        }
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Text from the PC not handled", error)
      }
    }
  }

  private fun copy(context: Context, text: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    clipboard.setPrimaryClip(ClipData.newPlainText("SyncR", text))
  }

  private fun browser(link: String) =
    Intent(Intent.ACTION_VIEW, Uri.parse(link)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  private fun open(context: Context, link: String) {
    try {
      context.startActivity(browser(link))
    } catch (error: Exception) {
      copy(context, link) // no app opens web addresses
    }
  }

  // May SyncR show notifications? (Android 13+ asks; before, only a switch in its settings)
  @JvmStatic
  fun alertsAllowed(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= 33 &&
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
    return NotificationManagerCompat.from(context).areNotificationsEnabled()
  }

  // The PC's name from the pairing ("PC" if none)
  private fun pcName(context: Context): String =
    PairingStore.read(context)?.let { runCatching { JSONObject(it).optString("name") }.getOrNull() }?.ifBlank { null } ?: "PC"

  @android.annotation.SuppressLint("MissingPermission") // checked by alertsAllowed
  private fun announce(context: Context, link: String) {
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.clip_links), NotificationManager.IMPORTANCE_HIGH))
    // Each link its own notification and tap (the code tells their PendingIntents apart)
    val id = link.hashCode()
    val tap = PendingIntent.getActivity(context, id, browser(link), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    val notification = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_link)
      .setContentTitle(context.getString(R.string.clip_link_from, pcName(context)))
      .setContentText(link)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .build()
    NotificationManagerCompat.from(context).notify(CHANNEL, id, notification)
  }
}
