package com.logiinx.syncr

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.UUID

// Texts shared to the Board (ShareToBoard.kt), waiting for SyncR's page: only the page can write in
// the encrypted database, and it may not be running. The page makes a card of each, then removes it
// here (PhonePlugin.kt). One file per text, so adding one never touches the others. Kept like the
// pairing (PairingStore.kt): encrypted with the Keystore key, in the app's folder that is never
// backed up.
object SharedCards {
  private const val FOLDER = "shared-cards"
  private const val UNFINISHED = ".new"

  // Tells SyncR's page that one was added; none while no page was started (PhonePlugin.kt)
  @Volatile var onAdded: (() -> Unit)? = null

  private fun folder(context: Context) = File(context.noBackupFilesDir, FOLDER)

  // Throws if it couldn't be saved. The id becomes the card's: asked for twice, still one card.
  // Written to a side file first, then swapped in, so a crash midway can't leave half a text.
  @Synchronized
  fun add(context: Context, text: String, title: String?) {
    val folder = folder(context)
    if (!folder.isDirectory && !folder.mkdirs()) throw IllegalStateException("No folder for shared texts")
    val id = UUID.randomUUID().toString()
    val content = JSONObject().put("id", id).put("at", System.currentTimeMillis()).put("text", text).put("title", title ?: JSONObject.NULL)
    val sealed = KeystoreBox.seal(content.toString().toByteArray(Charsets.UTF_8))
    val next = File(folder, id + UNFINISHED)
    try {
      FileOutputStream(next).use {
        it.write(sealed)
        it.fd.sync()
      }
      if (!next.renameTo(File(folder, id))) throw IllegalStateException("Shared text could not be saved")
    } catch (error: Exception) {
      next.delete()
      throw error
    }
  }

  // The waiting ones, oldest first: [{ id, at, text, title }]. One that can't be opened is left out
  // and stays (the Keystore may only be busy).
  @Synchronized
  fun waiting(context: Context): JSONArray {
    val files = folder(context).listFiles().orEmpty().filter { !it.name.endsWith(UNFINISHED) }
    val found = files.mapNotNull { file ->
      try {
        JSONObject(String(KeystoreBox.open(file.readBytes()), Charsets.UTF_8))
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Shared text could not be opened", error)
        null
      }
    }
    return JSONArray(found.sortedBy { it.getLong("at") })
  }

  // Its card is saved. The id comes from the page: only the name of a file really there counts.
  @Synchronized
  fun remove(context: Context, id: String) {
    val file = folder(context).listFiles().orEmpty().find { it.name == id } ?: return
    if (!file.delete()) throw IllegalStateException("Shared text could not be removed")
  }
}
