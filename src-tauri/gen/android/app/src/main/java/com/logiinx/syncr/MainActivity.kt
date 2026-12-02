package com.logiinx.syncr

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Light icons on the status and gesture bars: the app is dark only
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    // The link with the PC, before the page starts (its keeper may be running already: the
    // notification reader starts it too)
    PhoneLink.start(applicationContext)
    super.onCreate(savedInstanceState)
    // Android draws the app under its bars (time, battery; the gesture bar) and the keyboard,
    // so the page is kept between them (folded and open screens alike), on SyncR's background
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(Color.parseColor("#161616")) // --bg in index.css
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val kinds = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      val room = insets.getInsets(kinds)
      view.setPadding(room.left, room.top, room.right, room.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }
}
