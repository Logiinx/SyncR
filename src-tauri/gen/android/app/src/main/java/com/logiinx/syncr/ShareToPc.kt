package com.logiinx.syncr

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import java.util.concurrent.Executors

// "Send to PC" in Android's Share menu. Text: sends it to the PC over the link
// (PhoneLink.sendText), then Android's short bubble says how it went ("Sent to <PC>", "PC not
// reachable"...). Files (text with files: the files only): handed to FileTransfers.kt, whose
// service sends them, so Share closes at once. Listed only while paired (`follow`, from
// PairingStore.write and at start). Shows nothing; for text it stays open until the send is done:
// Samsung freezes an app a few seconds after it leaves the screen, which would stop the send
// halfway. Touches go through it to the app behind meanwhile.
class ShareToPc : Activity() {
  companion object {
    private val work = Executors.newSingleThreadExecutor()

    // Shown in the Share menu only while paired
    @JvmStatic
    fun follow(context: Context, paired: Boolean) {
      val state = if (paired) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
      context.packageManager.setComponentEnabledSetting(ComponentName(context, ShareToPc::class.java), state, PackageManager.DONT_KILL_APP)
    }

    // Android's bubble for sendText's answer
    @JvmStatic
    fun outcome(context: Context, answer: String): String = when (answer) {
      "sent" -> context.getString(R.string.clip_sent, PairingStore.pcName(context))
      "empty" -> context.getString(R.string.clip_empty)
      "too-long" -> context.getString(R.string.clip_too_long)
      "no-answer" -> context.getString(R.string.clip_no_answer)
      else -> context.getString(R.string.clip_unreachable)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)
    val files = streams(intent)
    if (files.isNotEmpty()) {
      FileTransfers.share(this, files)
      finish()
      return
    }
    val text = if (intent?.action == Intent.ACTION_SEND) intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() else null
    val app = applicationContext
    PhoneLink.start(app)
    work.execute {
      val answer = if (text.isNullOrBlank()) "empty" else PhoneLink.sendText(PhoneLink.whole(text))
      val message = outcome(app, answer)
      runOnUiThread {
        Toast.makeText(app, message, Toast.LENGTH_SHORT).show()
        finish()
      }
    }
  }

  // The shared files' addresses (one for Send, several for Send multiple), none for text
  private fun streams(intent: Intent?): List<Uri> {
    if (intent == null) return emptyList()
    val found = when (intent.action) {
      Intent.ACTION_SEND -> listOfNotNull(
        if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
      )
      Intent.ACTION_SEND_MULTIPLE ->
        (if (Build.VERSION.SDK_INT >= 33) intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else @Suppress("DEPRECATION") intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM)).orEmpty().filterNotNull()
      else -> emptyList()
    }
    return found.ifEmpty {
      // Text: a picture in the clip is only its preview (browsers add one to a shared link)
      if (intent.action == Intent.ACTION_SEND && !intent.getCharSequenceExtra(Intent.EXTRA_TEXT).isNullOrBlank()) return emptyList()
      // some apps only put them in the clip
      val clip = intent.clipData ?: return emptyList()
      (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    }
  }
}
