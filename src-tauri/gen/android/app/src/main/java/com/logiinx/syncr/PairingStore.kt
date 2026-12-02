package com.logiinx.syncr

import android.content.Context
import java.io.File

// The phone's pairing with the PC (phoneLink.ts: JSON with the key, the PC's name and address),
// the only copy: read by the page (PhonePlugin.kt) and by the link keeper (link_android.rs, the
// Rust part calls read and write straight), which also runs without the page. Kept in a file
// encrypted with the Keystore key (KeystoreBox.kt), in the app's folder that is never backed up.
// Never synced.
object PairingStore {
  private const val FILE = "phone-link"

  private fun file(context: Context) = File(context.noBackupFilesDir, FILE)

  // null: not paired (or the file can't be opened: then as if never paired)
  @JvmStatic @Synchronized
  fun read(context: Context): String? {
    val file = file(context)
    if (!file.exists()) return null
    return try {
      String(KeystoreBox.open(file.readBytes()), Charsets.UTF_8)
    } catch (error: Exception) {
      android.util.Log.e("SyncR", "Pairing could not be opened", error)
      null
    }
  }

  // null removes it. Written to a side file first, then swapped in, so a crash midway can't leave
  // half a pairing.
  @JvmStatic @Synchronized
  fun write(context: Context, pairing: String?) {
    val file = file(context)
    if (pairing == null) {
      file.delete()
      return
    }
    val next = File(file.parentFile, "$FILE.new")
    next.writeBytes(KeystoreBox.seal(pairing.toByteArray(Charsets.UTF_8)))
    if (!next.renameTo(file)) throw IllegalStateException("Pairing could not be saved")
  }
}
