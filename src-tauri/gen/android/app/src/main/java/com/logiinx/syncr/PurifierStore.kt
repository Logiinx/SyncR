package com.logiinx.syncr

import android.content.Context
import java.io.File

// A copy of the air purifier's VeSync sign-in (vesync.ts: token, account, server, purifier; no
// email, no password), so the quick settings tile can read and control the purifier with SyncR
// closed (Vesync.kt). Written by the page while the module is on and signed in with a purifier,
// removed otherwise (purifierLive.ts): no copy = the tile is grayed. Kept like the pairing
// (PairingStore.kt): encrypted with the Keystore key, in the app's folder that is never backed up.
object PurifierStore {
  private const val FILE = "purifier-link"

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  // null: none (or the file can't be opened: then as if none)
  @JvmStatic @Synchronized
  fun read(context: Context): String? {
    val file = file(context)
    if (!file.exists()) return null
    return try {
      String(KeystoreBox.open(file.readBytes()), Charsets.UTF_8)
    } catch (error: Exception) {
      android.util.Log.e("SyncR", "Purifier sign-in could not be opened", error)
      null
    }
  }

  // null removes it. Written to a side file first, then swapped in.
  @JvmStatic @Synchronized
  fun write(context: Context, link: String?) {
    val file = file(context)
    if (link == null) {
      file.delete()
      return
    }
    val next = File(file.parentFile, "$FILE.new")
    next.writeBytes(KeystoreBox.seal(link.toByteArray(Charsets.UTF_8)))
    if (!next.renameTo(file)) throw IllegalStateException("Purifier sign-in could not be saved")
  }
}
