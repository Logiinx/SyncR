package com.logiinx.syncr

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.view.WindowManager
import java.util.concurrent.Executors

// The air purifier's quick settings tile, "Purifier": lit while it runs, its line shows the mode
// and the PM2.5 number ("Auto · PM2.5 8", "Off · PM2.5 8"). Read when the panel is pulled down,
// with SyncR closed too (Vesync.kt, with the sign-in copy of PurifierStore.kt). Dim with "Sign in
// to VeSync" (no copy: module off, signed out, no purifier; or VeSync refused the token) or "Not
// reachable". A tap opens the mini remote (PurifierRemote.kt), or Settings → Air purifier when
// there's no copy.
// Long-press: SyncR's purifier page (MainActivity, fromTile). The last reading is kept, so the
// tile and the remote show it at once.
class PurifierTile : TileService() {
  private val main = Handler(Looper.getMainLooper())
  @Volatile private var listening = false

  override fun onStartListening() {
    listening = true
    show(lastReading(this))
    refresh()
  }

  override fun onStopListening() {
    listening = false
  }

  // The remote whenever there's a sign-in copy, even after a failed reading: it reads again at
  // once and says what went wrong. No copy: Settings → Air purifier.
  // Android sometimes refuses the remote (the panel closing, just after an update): SyncR's
  // purifier page instead, rather than a crash.
  override fun onClick() {
    val link = Vesync.link(this) ?: return open(this, SETTINGS)
    try {
      showDialog(PurifierRemote(this, link, openSyncR = { open(this, it) }, kept = ::showLast))
    } catch (error: WindowManager.BadTokenException) {
      android.util.Log.w("SyncR", "Purifier tile: remote refused, page instead", error)
      open(this, PAGE)
    }
  }

  // The remote changed or read the purifier: shown on the tile if the panel is open
  private fun showLast() {
    if (listening) show(lastReading(this))
  }

  // Asks VeSync (not again within a few seconds: pulling the panel twice in a row)
  private fun refresh() {
    val link = Vesync.link(this)
    if (link == null) {
      save(this, Reading(SIGN_IN))
      show(lastReading(this))
      return
    }
    if (System.currentTimeMillis() - lastAt(this) < AGAIN_AFTER) return
    reader.execute {
      val reading = try {
        readingOf(Vesync.readStatus(link))
      } catch (error: Vesync.VesyncException) {
        android.util.Log.w("SyncR", "Purifier tile: ${error.problem} ${error.message}")
        // Signed out: only grayed here; the page clears the copy the next time it reads
        val refused = error.problem == "signed-out" || error.problem == "wrong-login"
        Reading(if (refused) SIGN_IN else UNREACHABLE, pm25 = lastReading(this).pm25)
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Purifier tile", error)
        Reading(UNREACHABLE, pm25 = lastReading(this).pm25)
      }
      save(this, reading)
      main.post { if (listening) show(reading) }
    }
  }

  private fun show(reading: Reading) {
    val tile = qsTile ?: return
    tile.state = if (reading.kind == ON) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
    tile.label = getString(R.string.purifier_tile)
    tile.icon = Icon.createWithResource(this, R.drawable.ic_purifier)
    val line = lineOf(this, reading)
    if (Build.VERSION.SDK_INT >= 29) tile.subtitle = line
    else tile.contentDescription = listOfNotNull(tile.label, line).joinToString(", ")
    tile.updateTile()
  }

  // What the tile last saw (nothing private: on/off, mode, speed, PM2.5, the ring's color, timer)
  data class Reading(
    val kind: String,
    val mode: String = "",
    val level: Int = 0,
    val pm25: Int? = null,
    val airLevel: Int? = null,
    val timerTotal: Int = 0, // seconds; 0: no timer
    val timerRemain: Int = 0,
  )

  companion object {
    private const val ON = "on"
    private const val OFF = "off"
    private const val SIGN_IN = "sign-in"
    private const val UNREACHABLE = "unreachable"
    private const val NONE = "none" // never read yet
    private const val AGAIN_AFTER = 5_000L // ms
    private const val PREFS = "purifier-tile"

    // Where a tap or a long-press goes (purifierTile.ts on the page)
    const val PAGE = "purifier"
    const val SETTINGS = "settings"
    const val PC = "pc" // Settings → PC (the "Send to PC" tile's long-press)

    private val reader = Executors.newSingleThreadExecutor()

    // "Auto · PM2.5 8", "Speed 2 · PM2.5 8", "Off · PM2.5 8", "Sign in to VeSync"…; null: no line yet
    private fun lineOf(context: Context, reading: Reading): String? {
      val state = when (reading.kind) {
        ON -> when (reading.mode) {
          "auto" -> context.getString(R.string.purifier_auto)
          "sleep" -> context.getString(R.string.purifier_sleep)
          else -> context.getString(R.string.purifier_speed, reading.level)
        }
        OFF -> context.getString(R.string.purifier_off)
        SIGN_IN -> return context.getString(R.string.purifier_sign_in)
        UNREACHABLE -> return context.getString(R.string.purifier_unreachable)
        else -> return null
      }
      return if (reading.pm25 == null) state else context.getString(R.string.purifier_pm25, state, reading.pm25)
    }

    private fun readingOf(status: Vesync.Status) = Reading(if (status.on) ON else OFF, status.mode, status.level,
      status.pm25, status.airLevel, status.timer?.total ?: 0, status.timer?.remain ?: 0)

    // The remote's first look: the last reading and when it was made (null: none to show)
    fun lastStatus(context: Context): Pair<Vesync.Status, Long>? {
      val r = lastReading(context)
      if (r.kind != ON && r.kind != OFF) return null
      val timer = if (r.timerTotal > 0) Vesync.Timer(-1, r.timerTotal, r.timerRemain) else null
      return Vesync.Status(r.kind == ON, r.mode, r.level, r.airLevel, r.pm25, timer) to lastAt(context)
    }

    // What the remote read or changed, kept for the tile (a read problem grays it, as its own)
    fun remember(context: Context, status: Vesync.Status?, problem: String?) {
      val pm25 = status?.pm25 ?: lastReading(context).pm25
      save(context, when {
        problem == "signed-out" || problem == "wrong-login" -> Reading(SIGN_IN, pm25 = pm25)
        problem != null -> Reading(UNREACHABLE, pm25 = pm25)
        status != null -> readingOf(status)
        else -> return
      })
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun lastReading(context: Context): Reading {
      val prefs = prefs(context)
      val pm25 = prefs.getInt("pm25", -1)
      val air = prefs.getInt("air", -1)
      return Reading(prefs.getString("kind", NONE) ?: NONE, prefs.getString("mode", "") ?: "", prefs.getInt("level", 0),
        if (pm25 >= 0) pm25 else null, if (air >= 0) air else null, prefs.getInt("timerTotal", 0), prefs.getInt("timerRemain", 0))
    }

    private fun lastAt(context: Context) = prefs(context).getLong("at", 0)

    private fun save(context: Context, reading: Reading) {
      prefs(context).edit()
        .putString("kind", reading.kind)
        .putString("mode", reading.mode)
        .putInt("level", reading.level)
        .putInt("pm25", reading.pm25 ?: -1)
        .putInt("air", reading.airLevel ?: -1)
        .putInt("timerTotal", reading.timerTotal)
        .putInt("timerRemain", reading.timerRemain)
        .putLong("at", if (reading.kind == ON || reading.kind == OFF) System.currentTimeMillis() else 0)
        .apply()
    }

    // The link the page reads (purifierTile.ts): `at` lets it handle each one once, even after a
    // reload (the link that started the app stays there)
    fun linkTo(to: String): Uri = Uri.parse("syncr-tile://$to?at=${System.currentTimeMillis()}")

    // Opens SyncR on the page (PAGE) or on Settings → Air purifier (SETTINGS)
    fun intentTo(context: Context, to: String): Intent =
      Intent(Intent.ACTION_VIEW, linkTo(to), context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    // The same from a tile, closing the panel (unlocks first)
    fun open(tile: TileService, to: String) {
      val intent = intentTo(tile, to)
      val go = {
        if (Build.VERSION.SDK_INT >= 34) {
          tile.startActivityAndCollapse(PendingIntent.getActivity(tile, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        } else {
          @Suppress("DEPRECATION")
          tile.startActivityAndCollapse(intent)
        }
      }
      if (tile.isLocked) tile.unlockAndRun(go) else go()
    }
  }
}
