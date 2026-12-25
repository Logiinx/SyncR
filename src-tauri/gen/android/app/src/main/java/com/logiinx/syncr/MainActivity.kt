package com.logiinx.syncr

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.service.quicksettings.TileService
import android.view.KeyEvent
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

// The page's background behind the phone's bars: --bg in index.css (#161616), or black with
// Settings → Background on Black / All black. The page sends it (PhonePlugin.backgroundColor),
// and it's kept for the next start.
private const val LOOK = "look"
private const val BACKGROUND = "background"
private const val ANIMATIONS = "animations"

fun savedBackground(context: Context) =
  context.getSharedPreferences(LOOK, Context.MODE_PRIVATE).getInt(BACKGROUND, Color.parseColor("#161616"))

fun saveBackground(context: Context, color: Int) =
  context.getSharedPreferences(LOOK, Context.MODE_PRIVATE).edit().putInt(BACKGROUND, color).apply()

// Settings → Animations, sent and kept the same way: for what Android draws itself (AppLock.kt)
fun savedAnimations(context: Context) =
  context.getSharedPreferences(LOOK, Context.MODE_PRIVATE).getBoolean(ANIMATIONS, true)

fun saveAnimations(context: Context, on: Boolean) =
  context.getSharedPreferences(LOOK, Context.MODE_PRIVATE).edit().putBoolean(ANIMATIONS, on).apply()

class MainActivity : TauriActivity() {
  companion object {
    // SyncR is on screen: a link from the PC may open the browser at once (PhoneClipboard.kt)
    @Volatile var onScreen = false
  }

  // The fingerprint lock (Settings → App)
  val lock by lazy { AppLock(this) }

  override fun onStart() {
    super.onStart()
    lock.started()
  }

  override fun onResume() {
    super.onResume()
    onScreen = true
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) lock.focused()
  }

  override fun onPause() {
    onScreen = false
    lock.paused()
    super.onPause()
  }

  override fun onStop() {
    lock.stopped()
    super.onStop()
  }

  // Before Android 13, Back is a key: on the locked page it leaves SyncR (AppLock.kt)
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!lock.covering || event.keyCode != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(event)
    if (event.action == KeyEvent.ACTION_UP) moveTaskToBack(true)
    return true
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Light icons on the status and gesture bars: the app is dark only
    enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
    // The link with the PC, before the page starts (its keeper may be running already: the
    // notification reader starts it too)
    PhoneLink.start(applicationContext)
    // "Send to PC" in the Share menu only while paired (also right after an update)
    ShareToPc.follow(applicationContext, PairingStore.paired(applicationContext))
    // Not again when Android brings SyncR back (from the recent apps) with the tap that once opened it
    val fromRecents = (intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (savedInstanceState == null && !fromRecents) fromTile(intent)
    super.onCreate(savedInstanceState)
    lock.created(savedInstanceState == null)
    // Android draws the app under its bars (time, battery; the gesture bar) and the keyboard,
    // so the page is kept between them (folded and open screens alike), on SyncR's background
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(savedBackground(this))
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val kinds = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      val room = insets.getInsets(kinds)
      view.setPadding(room.left, room.top, room.right, room.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onNewIntent(intent: Intent) {
    fromTile(intent)
    super.onNewIntent(intent)
  }

  // A long-press on a quick settings tile opens SyncR this way: turned into a tile link, which the
  // page reads (purifierTile.ts). "Send to PC" (ClipboardTile.kt): Settings → PC. The purifier's
  // (PurifierTile.kt): its page, or Settings → Air purifier when the tile has no sign-in copy.
  private fun fromTile(intent: Intent?) {
    if (intent?.action != TileService.ACTION_QS_TILE_PREFERENCES) return
    val tile = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_COMPONENT_NAME, ComponentName::class.java)
    intent.action = Intent.ACTION_VIEW
    intent.data = when {
      tile?.className == ClipboardTile::class.java.name -> PurifierTile.linkTo(PurifierTile.PC)
      Vesync.link(this) != null -> PurifierTile.linkTo(PurifierTile.PAGE)
      else -> PurifierTile.linkTo(PurifierTile.SETTINGS)
    }
  }
}
