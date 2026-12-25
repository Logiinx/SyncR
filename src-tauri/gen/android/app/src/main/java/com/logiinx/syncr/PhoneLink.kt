package com.logiinx.syncr

import android.content.Context

// The calls into SyncR's Rust part for the link with the PC (link_android.rs): one link keeper
// per process, shared by the app's page and the notification reader (LinkReader.kt). Usable
// without the page: the reader runs alone after SyncR is swiped away.
object PhoneLink {
  init {
    System.loadLibrary("app_lib")
  }

  // Half an emoji (an app cutting a text in its middle) becomes "?": left in, it would garble all
  // the text's other emojis on the way to Rust
  fun whole(text: String) = String(text.toByteArray(Charsets.UTF_8), Charsets.UTF_8)

  // Android's side is ready: the app or the reader starting (more calls change nothing)
  @JvmStatic external fun start(context: Context)

  // The notification reader runs (true) or stopped (false): it keeps the link up meanwhile
  @JvmStatic external fun reading(on: Boolean)

  // Something may have brought the PC back in reach: tries at once if not connected
  @JvmStatic external fun nudge()

  // A text was shared to the Board (SharedCards.kt): the page, if there is one, makes its card now
  @JvmStatic external fun shared()

  // The reader's notifications (phone_notifications.rs): one posted or updated (JSON), one gone
  // (its key), or all gone (the reader stopped)
  @JvmStatic external fun posted(json: String)
  @JvmStatic external fun removed(key: String)
  @JvmStatic external fun cleared()

  // Sends a text to the PC (Share, the tile; phone_clipboard.rs): connects first if needed, waits
  // for "it arrived". Blocks up to ~10 s: never on Android's main thread. "sent", or why not:
  // "empty", "too-long", "not-connected", "no-answer".
  @JvmStatic external fun sendText(text: String): String

  // Sends files to the PC (FileTransfers.kt lists them as JSON, phone_files.rs) after the sends
  // already going; quick: gives the send's id (0: the list didn't read), the rest comes through
  // FileTransfers.event
  @JvmStatic external fun sendFiles(json: String): Long

  // Stops a transfer (Cancel in its notification)
  @JvmStatic external fun cancelFiles(id: Long)
}
