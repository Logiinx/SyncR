package com.logiinx.syncr

import android.app.Notification
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

// Keeps SyncR going while files go to or come from the PC (FileTransfers.kt), screen off too:
// Android wants such work in a foreground service with a notification, and a wake lock keeps the
// phone from sleeping meanwhile. Started for each send (Share or a picker, with what was chosen,
// which this service then may read until it stops) and when the PC's files come in; stops once
// no transfer is left.
class TransferService : Service() {
  companion object {
    const val TREE = "tree" // a picked folder (its address)

    // The running service, if any (Android's main thread only)
    var running: TransferService? = null
      private set

    private const val MAX_HOLD = 6 * 60 * 60 * 1000L // the wake lock's limit, just in case
  }

  private var lock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = this
    lock = getSystemService(PowerManager::class.java)?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SyncR:files")?.apply {
      setReferenceCounted(false)
      acquire(MAX_HOLD)
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    FileTransfers.foreground(this)
    val clip = intent?.clipData
    val uris = if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    val tree = intent?.getStringExtra(TREE)?.let { Uri.parse(it) }
    if (uris.isNotEmpty() || tree != null) FileTransfers.prepare(applicationContext, uris, tree)
    return START_NOT_STICKY
  }

  // FileTransfers' progress notification, as this service's
  fun show(id: Int, notification: Notification) {
    if (Build.VERSION.SDK_INT >= 29) startForeground(id, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    else startForeground(id, notification)
  }

  // No transfer left
  fun finish() {
    if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    stopSelf()
  }

  // Android 15+: a data transfer service may run 6 hours a day; past that, Android stops it (the
  // transfer goes on as long as Android lets SyncR run)
  override fun onTimeout(startId: Int, fgsType: Int) {
    finish()
  }

  override fun onDestroy() {
    running = null
    FileTransfers.serviceGone()
    lock?.let { if (it.isHeld) it.release() }
    super.onDestroy()
  }
}
