package com.logiinx.syncr

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.Animatable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.SystemClock
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

// The fingerprint lock (Settings → App → Privacy, off by default; PhoneLockSettings.tsx): asked at
// start and when coming back after more than AWAY. It covers the screen only: the page starts and
// syncs behind it, and the tiles, Share and the link with the PC go on.
// The cover is Android's, not the page's: it's there before the first frame, so the notes never
// flash. Over everything in the window but under Android's own question (fingerprint, or the
// phone's PIN). Cancelled: the cover stays, with its Unlock button (mockup fingerprint-lock.html, 1B).
// The phone's screen lock removed: nothing left to ask, so SyncR opens (only its owner can do that).
class AppLock(private val activity: MainActivity) {
  companion object {
    private const val AWAY = 60_000L
    // Unlocked (mockup unlock-animation.html, B): the lock opens (lock_opens.xml), then the page fades
    private const val FADE_AFTER = 300L
    private const val FADE = 220L
    private const val PREFS = "lock"
    private const val ON = "on"
    private const val BUTTON = "unlock"

    // Kept while the process lives, so Android remaking the window doesn't ask again
    private var locked = true
    private var leftAt = 0L

    // Older ones have no single question for both the fingerprint and the PIN
    val supported get() = Build.VERSION.SDK_INT >= 30
  }

  private val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private var cover: View? = null
  private var lockIcon: ImageView? = null
  private var askWhenShown = false
  private var question: CancellationSignal? = null
  private var onBack: Any? = null // OnBackInvokedCallback (Android 13+)
  private val whenOpen = mutableListOf<() -> Unit>()

  val on get() = supported && prefs.getBoolean(ON, false)
  val screenLock get() = activity.getSystemService(KeyguardManager::class.java).isDeviceSecure
  val covering get() = cover != null

  // fresh: SyncR was opened, not remade by Android (e.g. another text size)
  fun created(fresh: Boolean) {
    if (fresh) locked = true
    hideInRecents()
  }

  fun started() {
    if (!on) return
    // elapsedRealtime also counts while the phone sleeps, and changing the clock doesn't fool it
    if (leftAt != 0L && SystemClock.elapsedRealtime() - leftAt > AWAY) locked = true
    if (!locked) return
    show()
    askWhenShown = true
  }

  // Not at onResume: Android may still count SyncR as in the background there, and refuses to ask
  fun focused() {
    if (!askWhenShown) return
    askWhenShown = false
    unlock()
  }

  // Left while locked and back at once, before onStop: asked again too (its question doesn't pause SyncR)
  fun paused() {
    if (covering) askWhenShown = true
  }

  fun stopped() {
    if (!locked) leftAt = SystemClock.elapsedRealtime()
  }

  // Runs once the page can be seen: at once, or after the unlock
  fun onceOpen(run: () -> Unit) {
    if (covering) whenOpen.add(run) else run()
  }

  // Settings' switch: asked once first, both ways. done(false): cancelled, nothing changed.
  fun turn(value: Boolean, done: (Boolean) -> Unit) {
    if (!supported || (value && !screenLock)) return done(false)
    val save = {
      prefs.edit().putBoolean(ON, value).apply()
      locked = false
      hideInRecents()
      done(true)
    }
    if (!screenLock) return save()
    ask(if (value) R.string.lock_turn_on else R.string.lock_turn_off) { yes -> if (yes) save() else done(false) }
  }

  private fun unlock() {
    if (!screenLock) return hide()
    ask(R.string.lock_ask) { yes -> if (yes) hide() }
  }

  // Android's window: fingerprint (or face), or the phone's PIN, pattern or password
  private fun ask(title: Int, answer: (Boolean) -> Unit) {
    if (Build.VERSION.SDK_INT < 30) return answer(false)
    question?.cancel()
    val signal = CancellationSignal()
    question = signal
    BiometricPrompt.Builder(activity)
      .setTitle(activity.getString(title))
      .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
      .setConfirmationRequired(false)
      .build()
      .authenticate(signal, activity.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = answer(true)
        override fun onAuthenticationError(code: Int, message: CharSequence) = answer(false)
      })
  }

  // The picture in the recent apps: blank while the lock is on. Screenshots still work, except
  // before Android 13, where only both can be blocked.
  private fun hideInRecents() {
    if (Build.VERSION.SDK_INT >= 33) activity.setRecentsScreenshotEnabled(!on)
    else activity.window.setFlags(if (on) WindowManager.LayoutParams.FLAG_SECURE else 0, WindowManager.LayoutParams.FLAG_SECURE)
  }

  private fun content(): ViewGroup = activity.findViewById(android.R.id.content)

  // In the window's own frame, not in the content: Tauri empties that when it adds the page
  private fun show() {
    if (cover != null) return
    val view = build()
    cover = view
    // The page behind gets no typing (its keyboard closes) and isn't read aloud
    content().descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
    content().clearFocus()
    content().importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    (activity.window.decorView as ViewGroup).addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    view.requestFocus()
    WindowCompat.getInsetsController(activity.window, view).hide(WindowInsetsCompat.Type.ime())
    if (Build.VERSION.SDK_INT >= 33) catchBack()
  }

  private fun hide() {
    locked = false
    leftAt = 0L
    askWhenShown = false // paused while its question was up: answered since
    val view = cover ?: return
    cover = null
    leave(view)
    content().descendantFocusability = ViewGroup.FOCUS_BEFORE_DESCENDANTS
    content().importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    content().getChildAt(0)?.requestFocus()
    if (Build.VERSION.SDK_INT >= 33) releaseBack()
    whenOpen.forEach { it() }
    whenOpen.clear()
  }

  // The note takes over at once: the cover leaving is only a picture, touches go through it.
  // With Animations off in SyncR, or on the phone, it goes at once.
  private fun leave(view: View) {
    val remove = { (view.parent as? ViewGroup)?.removeView(view); Unit }
    val icon = lockIcon
    lockIcon = null
    if (!savedAnimations(activity) || !ValueAnimator.areAnimatorsEnabled()) return remove()
    view.setOnTouchListener(null)
    view.isFocusableInTouchMode = false
    view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    view.findViewWithTag<View>(BUTTON)?.isClickable = false
    (icon?.drawable as? Animatable)?.start()
    view.animate().alpha(0f).setStartDelay(FADE_AFTER).setDuration(FADE).withLayer().withEndAction(remove)
  }

  // Back leaves SyncR instead of moving in the page behind (before Android 13:
  // MainActivity.dispatchKeyEvent). OVERLAY goes before the page's own, whichever came first.
  @RequiresApi(33)
  private fun catchBack() {
    val callback = OnBackInvokedCallback { activity.moveTaskToBack(true) }
    onBack = callback
    activity.onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, callback)
  }

  @RequiresApi(33)
  private fun releaseBack() {
    (onBack as? OnBackInvokedCallback)?.let { activity.onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
    onBack = null
  }

  private fun dp(value: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), activity.resources.displayMetrics).toInt()

  private fun text(id: Int, size: Float) = TextView(activity).apply {
    setText(id)
    setTextColor(Color.parseColor("#e4e4e4")) // --text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    gravity = Gravity.CENTER
  }

  // "SyncR is locked" up high (Android's question opens at the bottom), Unlock near the thumb
  @SuppressLint("ClickableViewAccessibility")
  private fun build(): View {
    val wrap = ViewGroup.LayoutParams.WRAP_CONTENT
    val root = LinearLayout(activity).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(savedBackground(activity))
      isFocusableInTouchMode = true
      setOnTouchListener { _, _ -> true } // nothing reaches the page
    }
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val room = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      view.setPadding(room.left, room.top, room.right, room.bottom)
      insets
    }
    val lock = ImageView(activity).apply {
      setImageResource(R.drawable.lock_opens) // still until it's unlocked
    }
    lockIcon = lock
    val title = text(R.string.lock_title, 20f).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) }
    val button = text(R.string.lock_unlock, 16f).apply {
      tag = BUTTON
      val accent = GradientDrawable().apply {
        cornerRadius = dp(8).toFloat()
        setColor(Color.parseColor("#2d4f7c")) // --accent
      }
      background = RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), accent, null)
      isFocusable = true
      setOnClickListener { unlock() }
      ViewCompat.setAccessibilityDelegate(this, object : androidx.core.view.AccessibilityDelegateCompat() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: androidx.core.view.accessibility.AccessibilityNodeInfoCompat) {
          super.onInitializeAccessibilityNodeInfo(host, info)
          info.className = android.widget.Button::class.java.name
        }
      })
    }
    root.addView(Space(activity), LinearLayout.LayoutParams(0, 0, 22f))
    root.addView(lock, LinearLayout.LayoutParams(dp(34), dp(34)))
    root.addView(title, LinearLayout.LayoutParams(wrap, wrap).apply { topMargin = dp(14) })
    root.addView(Space(activity), LinearLayout.LayoutParams(0, 0, 60f))
    root.addView(button, LinearLayout.LayoutParams(dp(260), dp(48)).apply { bottomMargin = dp(40) })
    return root
  }
}
