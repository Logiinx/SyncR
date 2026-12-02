package com.logiinx.syncr

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import androidx.core.content.ContextCompat

// SyncR's notification reader ("notification access", allowed by the user in Android's
// settings). Android keeps it running by itself, also with SyncR swiped away (then in a new
// process, without the page), so it keeps the link with the PC up (PhoneLink.kt): no permanent
// notification needed (phase 3's background test). It tries to reconnect at once when a
// notification comes, the screen turns on or the Wi-Fi comes back. Sending the notifications
// to the PC comes in phase 3, step 2.
class LinkReader : NotificationListenerService() {
  private var screen: BroadcastReceiver? = null
  private var wifi: ConnectivityManager.NetworkCallback? = null

  override fun onListenerConnected() {
    PhoneLink.start(applicationContext)
    PhoneLink.reading(true)
    watch()
  }

  override fun onListenerDisconnected() {
    unwatch()
    PhoneLink.reading(false)
  }

  override fun onDestroy() {
    unwatch()
    super.onDestroy()
  }

  override fun onNotificationPosted(notification: StatusBarNotification?) {
    PhoneLink.nudge()
  }

  private fun watch() {
    if (screen == null) {
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) = PhoneLink.nudge()
      }
      ContextCompat.registerReceiver(this, receiver, IntentFilter(Intent.ACTION_SCREEN_ON), ContextCompat.RECEIVER_NOT_EXPORTED)
      screen = receiver
    }
    if (wifi == null) {
      val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = PhoneLink.nudge()
      }
      val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
      try {
        getSystemService(ConnectivityManager::class.java).registerNetworkCallback(request, callback)
        wifi = callback
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Wi-Fi changes not watched", error)
      }
    }
  }

  private fun unwatch() {
    screen?.let { runCatching { unregisterReceiver(it) } }
    screen = null
    wifi?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
    wifi = null
  }
}
