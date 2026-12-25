package com.logiinx.syncr

import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import java.util.concurrent.Executors

// The "Send to PC" tile's small box (mockup .claude/mockups/clipboard-tile.html, W3 with 8 px
// corners): a box at the bottom of the screen, nothing dimmed, touches outside it go to the app
// behind. Android lets only the app with the focus read the clipboard, so the box reads it once
// it has the focus, then sends it (PhoneLink.sendText): "Sending to <PC>…" → "Sent to <PC>"
// (closes after 1 s) or what went wrong, the Share bubble's words (stays 3 s). A tap on the box
// closes it once the send is done.
class ClipTileBox : Activity() {
  private val main = Handler(Looper.getMainLooper())
  private var started = false
  private var done = false

  private lateinit var spinner: ProgressBar
  private lateinit var icon: ImageView
  private lateinit var title: TextView
  private lateinit var hint: TextView

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL)
    window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    window.setGravity(Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL)
    window.attributes = window.attributes.apply { y = dp(56) }
    setContentView(build())
    title.text = getString(R.string.clip_sending, PairingStore.pcName(this))
    // The focus normally comes at once; if not, try anyway (then "Nothing to send")
    main.postDelayed({ start() }, FOCUS_WAIT)
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) start()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    super.onDestroy()
  }

  private fun start() {
    if (started) return
    started = true
    val text = clipboardText()
    val app = applicationContext
    PhoneLink.start(app)
    work.execute {
      val answer = if (text.isNullOrBlank()) "empty" else PhoneLink.sendText(PhoneLink.whole(text))
      runOnUiThread { show(answer) }
    }
  }

  // Text only: a copied picture (or nothing copied) = nothing to send
  private fun clipboardText(): String? {
    val clip = (getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip ?: return null
    if (clip.itemCount == 0 || !clip.description.hasMimeType("text/*")) return null
    return clip.getItemAt(0).coerceToText(this)?.toString()
  }

  private fun show(answer: String) {
    if (isFinishing || isDestroyed) return
    done = true
    val sent = answer == "sent"
    spinner.visibility = View.GONE
    icon.visibility = View.VISIBLE
    icon.setImageResource(if (sent) R.drawable.ic_check else R.drawable.ic_alert)
    icon.imageTintList = ColorStateList.valueOf(if (sent) GREEN else RED)
    title.text = ShareToPc.outcome(this, answer)
    // "PC not reachable": what to do about it
    val unreachable = answer !in listOf("sent", "empty", "too-long", "no-answer")
    if (unreachable) {
      hint.text = getString(R.string.clip_unreachable_hint)
      hint.visibility = View.VISIBLE
    }
    main.postDelayed({ finish() }, if (sent) SENT_STAYS else ERROR_STAYS)
  }

  // ---------- Look ----------

  private fun build(): View {
    val row = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      gravity = Gravity.CENTER_VERTICAL
      background = GradientDrawable().apply {
        setColor(BG)
        cornerRadius = dp(8).toFloat()
        setStroke(dp(1), BORDER_STRONG)
      }
      elevation = dp(6).toFloat()
      setPadding(dp(14), dp(9), dp(14), dp(9))
      setOnClickListener { if (done) finish() }
    }
    spinner = ProgressBar(this, null, android.R.attr.progressBarStyleSmall).apply {
      indeterminateTintList = ColorStateList.valueOf(BLUE)
    }
    row.addView(spinner, LinearLayout.LayoutParams(dp(18), dp(18)))
    icon = ImageView(this).apply { visibility = View.GONE }
    row.addView(icon, LinearLayout.LayoutParams(dp(18), dp(18)))
    val words = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    val widest = resources.displayMetrics.widthPixels - dp(100)
    title = TextView(this).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setTextColor(TEXT)
      maxWidth = widest
    }
    hint = TextView(this).apply {
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
      setTextColor(DIM)
      maxWidth = widest
      visibility = View.GONE
    }
    words.addView(title)
    words.addView(hint)
    row.addView(words, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { marginStart = dp(8) })
    // Room around the box for its shadow
    return FrameLayout(this).apply {
      setPadding(dp(10), dp(10), dp(10), dp(10))
      addView(row)
    }
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  companion object {
    private val work = Executors.newSingleThreadExecutor()
    private const val FOCUS_WAIT = 1_500L // ms
    private const val SENT_STAYS = 1_000L // ms
    private const val ERROR_STAYS = 3_000L // ms

    // SyncR's colors (index.css): --bg-overlay, --border-strong, --text, --text-dim, --link,
    // --text-green, --text-red
    private val BG = Color.parseColor("#202020")
    private val BORDER_STRONG = Color.parseColor("#3a3a3a")
    private val TEXT = Color.parseColor("#e4e4e4")
    private val DIM = Color.parseColor("#808080")
    private val BLUE = Color.parseColor("#7aa7e0")
    private val GREEN = Color.parseColor("#7ccb8c")
    private val RED = Color.parseColor("#f0716b")
  }
}
