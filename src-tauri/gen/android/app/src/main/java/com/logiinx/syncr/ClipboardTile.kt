package com.logiinx.syncr

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

// The "Send to PC" quick settings tile (mockup .claude/mockups/clipboard-tile.html): sends what's
// copied on the phone to the PC. Never lit (a button, not a switch); its line is the PC's name.
// Not paired: grayed, "Not paired" (Android ignores taps on a grayed tile). A tap opens the
// small box (ClipTileBox.kt), which reads the clipboard (Android lets only the app on screen read
// it) and sends it. Locked phone: Android's unlock screen first (the clipboard can be private).
// Long-press: Settings → PC (MainActivity.fromTile).
class ClipboardTile : TileService() {
  override fun onStartListening() {
    val tile = qsTile ?: return
    val paired = PairingStore.paired(this)
    tile.state = if (paired) Tile.STATE_INACTIVE else Tile.STATE_UNAVAILABLE
    tile.label = getString(R.string.share_to_pc)
    tile.icon = Icon.createWithResource(this, R.drawable.ic_clip_send)
    val line = if (paired) PairingStore.pcName(this) else getString(R.string.clip_not_paired)
    if (Build.VERSION.SDK_INT >= 29) tile.subtitle = line
    else tile.contentDescription = "${tile.label}, $line"
    tile.updateTile()
  }

  override fun onClick() {
    if (!PairingStore.paired(this)) return
    val intent = Intent(this, ClipTileBox::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val go = {
      if (Build.VERSION.SDK_INT >= 34) {
        startActivityAndCollapse(PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
      } else {
        @Suppress("DEPRECATION")
        startActivityAndCollapse(intent)
      }
    }
    if (isLocked) unlockAndRun(go) else go()
  }
}
