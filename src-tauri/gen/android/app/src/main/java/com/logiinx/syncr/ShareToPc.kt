package com.logiinx.syncr

import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import java.util.concurrent.Executors

// "Send to PC" in Android's Share menu, for text only (files come later): sends it to the PC over
// the link (PhoneLink.sendText), then Android's short bubble says how it went ("Sent to <PC>",
// "PC not reachable"...). Listed only while paired (`follow`, from PairingStore.write and at
// start). Shows nothing, but stays open until the send is done: Samsung freezes an app a few
// seconds after it leaves the screen, which would stop the send halfway. Touches go through it
// to the app behind meanwhile.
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
    val text = if (intent?.action == Intent.ACTION_SEND) intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() else null
    val app = applicationContext
    PhoneLink.start(app)
    work.execute {
      val answer = if (text.isNullOrBlank()) "empty" else PhoneLink.sendText(text)
      val message = outcome(app, answer)
      runOnUiThread {
        Toast.makeText(app, message, Toast.LENGTH_SHORT).show()
        finish()
      }
    }
  }
}
