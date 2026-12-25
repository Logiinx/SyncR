package com.logiinx.syncr

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat

// The purifier's mini remote (PurifierRemote.kt) without the quick settings tile: opened by the small
// "Purifier" app (purifier/, installed by PurifierApp.kt) or by its shortcut (PurifierShortcut, below),
// so by One Hand Operation too. Shows only the remote, at the bottom near the thumb, over the app in
// use; closed with it. No sign-in copy: Settings → Air purifier, as the tile.
class PurifierEntry : Activity() {
  private var remote: PurifierRemote? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val link = Vesync.link(this)
    if (link == null) {
      openSyncR(PurifierTile.SETTINGS)
      finish()
      return
    }
    remote = PurifierRemote(this, link, atBottom = true, openSyncR = ::openSyncR, closed = ::finish).also { it.show() }
  }

  // Folded, unfolded or turned (configChanges): the remote stays, at its new width
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    remote?.place()
  }

  // Also when leaving to another app or turning the screen off (noHistory)
  override fun onDestroy() {
    remote?.dismiss()
    super.onDestroy()
  }

  private fun openSyncR(to: String) = startActivity(PurifierTile.intentTo(this, to))
}

// Android's list of shortcuts to add (home screen, One Hand Operation's "Home screen shortcuts"):
// picked there, it hands over the "Purifier" shortcut and closes. Shows nothing.
class PurifierShortcut : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (intent?.action == Intent.ACTION_CREATE_SHORTCUT) {
      val shortcut = ShortcutInfoCompat.Builder(this, "purifier")
        .setShortLabel(getString(R.string.purifier_tile))
        .setIcon(IconCompat.createWithResource(this, R.drawable.ic_purifier_app))
        .setIntent(Intent(Intent.ACTION_MAIN).setClass(this, PurifierEntry::class.java))
        .build()
      setResult(RESULT_OK, ShortcutManagerCompat.createShortcutResultIntent(this, shortcut))
    }
    finish()
  }
}
