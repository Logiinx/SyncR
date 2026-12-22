package com.logiinx.syncr

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.widget.Toast

// "Add to Board" in Android's Share menu, for text and links: keeps the text for SyncR's page
// (SharedCards.kt), which makes a card of it (at once if it runs, else at its next start), and says
// so in Android's short bubble. Shows nothing else: you stay in the app you share from. Saved before it closes, on
// purpose: once closed, Samsung may freeze SyncR at any time.
class ShareToBoard : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    Toast.makeText(applicationContext, save(), Toast.LENGTH_SHORT).show()
    finish()
  }

  // The bubble's words. The title: a browser gives the page's next to its address.
  private fun save(): Int {
    if (intent?.action != Intent.ACTION_SEND) return R.string.board_empty
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    if (text.isNullOrBlank()) {
      // a text file counts as text for Android, but only its address comes
      return if (intent.hasExtra(Intent.EXTRA_STREAM)) R.string.board_text_only else R.string.board_empty
    }
    val title = listOf(Intent.EXTRA_SUBJECT, Intent.EXTRA_TITLE)
      .firstNotNullOfOrNull { name -> intent.getCharSequenceExtra(name)?.toString()?.ifBlank { null } }
    return try {
      SharedCards.add(applicationContext, text, title)
      SharedCards.onAdded?.invoke()
      R.string.board_added
    } catch (error: Exception) {
      android.util.Log.e("SyncR", "Shared text could not be saved", error)
      R.string.board_not_added
    }
  }
}
