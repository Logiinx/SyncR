package com.logiinx.syncr

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// Cancel in the progress notification (FileTransfers.kt): Rust stops that transfer and removes
// what it saved; its row and notification go
class CancelTransfer : BroadcastReceiver() {
  companion object {
    const val ID = "id"
  }

  override fun onReceive(context: Context, intent: Intent) {
    FileTransfers.cancel(intent.getLongExtra(ID, 0L))
  }
}
