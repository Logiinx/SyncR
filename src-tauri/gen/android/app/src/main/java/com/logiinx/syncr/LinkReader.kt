package com.logiinx.syncr

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.telecom.TelecomManager
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

// SyncR's notification reader ("notification access", allowed by the user in Android's
// settings). Android keeps it running by itself, also with SyncR swiped away (then in a new
// process, without the page), so it keeps the link with the PC up (PhoneLink.kt): no permanent
// notification needed (phase 3's background test). It tries to reconnect at once when a
// notification comes, the screen turns on or the Wi-Fi comes back.
//
// It also hands every notification to SyncR's Rust part (phone_notifications.rs), which sends
// the ones the PC's filter lets through, and does what the PC asks: dismiss, the app list, pressing
// a button (Rust calls `dismiss`, `apps` and `act` below by name).
class LinkReader : NotificationListenerService() {
  private var screen: BroadcastReceiver? = null
  private var wifi: ConnectivityManager.NetworkCallback? = null

  companion object {
    private const val SIZE = 64 // app icons and contact photos, in pixels

    // The running reader, for dismissing from the PC
    @Volatile private var running: LinkReader? = null

    // One thread for all hand-overs: in order, and never on Android's main thread (icons are
    // drawn, the link may be slow)
    private val work = Executors.newSingleThreadExecutor()

    // Per app: its name and icon (base64 PNG), memory only. Touched on `work` only.
    private val apps = HashMap<String, Pair<String, String?>>()

    // Called by Rust (link_android.rs): removes these notifications from the phone (dismissed on
    // the PC). `keys`: a JSON list. The last one of a group takes the group's own notification ("2 new
    // messages") with it, as a swipe does: Android would leave it there alone. Never while others of
    // the group stay: it would take them along.
    @JvmStatic
    fun dismiss(keys: String) {
      val reader = running ?: return
      try {
        val list = JSONArray(keys)
        val going = (0 until list.length()).map { list.getString(it) }.toSet()
        val (heads, others) = (reader.activeNotifications ?: emptyArray()).partition { it.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0 }
        val groups = others.filter { it.key in going }.map { it.groupKey }.toSet()
        val staying = others.filter { it.key !in going }.map { it.groupKey }.toSet()
        val empty = heads.filter { it.isClearable && it.groupKey in groups && it.groupKey !in staying }.map { it.key }
        reader.cancelNotifications((going + empty).toTypedArray())
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Notifications not dismissed", error)
      }
    }

    // Called by Rust: presses the button at `index` of this notification (Reply: with `text`).
    // False if it's gone or refused.
    @JvmStatic
    fun act(key: String, index: Int, text: String?): Boolean {
      val reader = running ?: return false
      return try {
        val found = reader.getActiveNotifications(arrayOf(key))?.firstOrNull() ?: return false
        if (index == DECLINE) {
          (decline(found.notification) ?: return false).send()
          return true
        }
        val action = found.notification.actions?.getOrNull(index) ?: return false
        val intent = action.actionIntent ?: return false
        if (text == null) {
          intent.send()
          return true
        }
        val all = action.remoteInputs ?: return false
        val inputs = all.filter { it.allowFreeFormInput }
        if (inputs.isEmpty()) return false
        val results = Bundle()
        inputs.forEach { results.putCharSequence(it.resultKey, text) }
        val filled = Intent()
        RemoteInput.addResultsToIntent(all, filled, results)
        intent.send(reader, 0, filled)
        true
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Button not pressed", error)
        false
      }
    }

    // A ringing call's Decline, as a button number of its own: found again when pressed, by the
    // call's own field or its words (its place among the buttons may change)
    private const val DECLINE = 1000

    // Android's call notifications (12 and later, their fields' names from Notification.CallStyle)
    private const val CALL_TYPE = "android.callType" // 1 ringing, 2 answered, 3 screened (ringing too)
    private const val CALL_DECLINE = "android.declineIntent"
    private const val CALL_PERSON = "android.callPerson"

    // Decline's words, for a call notification without those fields (the phone's language)
    private val DECLINE_WORDS = setOf("decline", "reject", "refuser", "rejeter", "décliner")

    // The apps showing the phone's own calls (they aren't in the phone's app list), next to the
    // default phone app
    private val PHONE_APPS = setOf(
      "com.samsung.android.incallui", "com.samsung.android.dialer", "com.google.android.dialer",
      "com.android.incallui", "com.android.dialer", "com.android.server.telecom", "com.android.phone",
    )

    // What declines this call; none if it isn't found, or if it opens an app (Android blocks that
    // from the background)
    private fun decline(n: Notification): PendingIntent? {
      @Suppress("DEPRECATION")
      val own = n.extras.getParcelable<android.os.Parcelable>(CALL_DECLINE) as? PendingIntent
      val found = own ?: n.actions?.firstOrNull { it.title?.toString()?.trim()?.lowercase() in DECLINE_WORDS }?.actionIntent
      if (found != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && found.isActivity) return null
      return found
    }

    // The app list's icons, drawn once per process (by package)
    private val listIcons = java.util.concurrent.ConcurrentHashMap<String, String>()

    // Called by Rust: the phone's apps that have a launcher icon (SyncR excepted), by name, as
    // JSON [{app, name, icon}, …] (icon: base64 PNG or null)
    @JvmStatic
    fun apps(context: Context): String {
      val manager = context.packageManager
      val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
      @Suppress("DEPRECATION") val found = manager.queryIntentActivities(launcher, 0)
      val names = HashMap<String, String>()
      for (info in found) {
        val app = info.activityInfo.packageName
        if (app != context.packageName) names[app] = info.loadLabel(manager).toString()
      }
      val list = JSONArray()
      for ((app, name) in names.entries.sortedBy { it.value.lowercase() }) {
        val icon = listIcons[app] ?: try {
          png(manager.getApplicationIcon(app))?.also { listIcons[app] = it }
        } catch (error: Exception) { null }
        list.put(JSONObject().put("app", app).put("name", name).put("icon", icon ?: JSONObject.NULL))
      }
      return list.toString()
    }

    // Called by Rust: SyncR has notification access (Android's "Notification read, reply &
    // control" switch)
    @JvmStatic
    fun access(context: Context): Boolean =
      NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)

    // A picture as a small square PNG (base64), cropped to fill it
    private fun png(drawable: Drawable?): String? {
      drawable ?: return null
      val bitmap = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
      val (width, height) = drawable.intrinsicWidth to drawable.intrinsicHeight
      if (width > 0 && height > 0) {
        val scale = SIZE / minOf(width, height).toFloat()
        val (w, h) = (width * scale).toInt() to (height * scale).toInt()
        drawable.setBounds((SIZE - w) / 2, (SIZE - h) / 2, (SIZE - w) / 2 + w, (SIZE - h) / 2 + h)
      } else {
        drawable.setBounds(0, 0, SIZE, SIZE)
      }
      drawable.draw(Canvas(bitmap))
      val out = ByteArrayOutputStream()
      bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
      bitmap.recycle()
      return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }
  }

  override fun onListenerConnected() {
    running = this
    PhoneLink.start(applicationContext)
    PhoneLink.reading(true)
    watch()
    // Everything it shows now (the PC gets the ones under ~2 min old as pop-ups)
    val shown = try { activeNotifications } catch (error: Exception) { null } ?: return
    val ranking = currentRanking
    for (notification in shown) {
      val rank = rank(notification, ranking)
      work.execute { hand(notification, rank) }
    }
  }

  override fun onListenerDisconnected() {
    running = null
    unwatch()
    work.execute { PhoneLink.cleared() }
    PhoneLink.reading(false)
  }

  override fun onDestroy() {
    if (running === this) running = null
    unwatch()
    super.onDestroy()
  }

  override fun onNotificationPosted(notification: StatusBarNotification?, ranking: RankingMap?) {
    PhoneLink.nudge()
    notification ?: return
    val rank = rank(notification, ranking)
    work.execute { hand(notification, rank) }
  }

  override fun onNotificationRemoved(notification: StatusBarNotification?) {
    val key = notification?.key ?: return
    work.execute { PhoneLink.removed(key) }
  }

  // silent: in Android's "Silent" part · held: held back by Do Not Disturb (what it lets through,
  // like favorite contacts, isn't). The PC lists both, never pops them up.
  private class Rank(val silent: Boolean, val held: Boolean)

  private fun rank(notification: StatusBarNotification, map: RankingMap?): Rank {
    val ranking = Ranking()
    if (map?.getRanking(notification.key, ranking) != true) return Rank(silent = false, held = false)
    return Rank(ranking.importance < NotificationManager.IMPORTANCE_DEFAULT, !ranking.matchesInterruptionFilter())
  }

  // Hands one notification to Rust, or says it's gone if it isn't sent (an update may turn a
  // sent one into one that isn't)
  private fun hand(notification: StatusBarNotification, rank: Rank) {
    val json = try {
      describe(notification, rank)
    } catch (error: Exception) {
      android.util.Log.e("SyncR", "A notification didn't read", error)
      null
    }
    if (json != null) PhoneLink.posted(PhoneLink.whole(json)) else PhoneLink.removed(notification.key)
  }

  // The notification as Rust reads it (`Posted` in phone_notifications.rs), or null if not sent:
  // SyncR's own, ongoing ones (music, downloads, "USB connected"), ones that can't be cleared,
  // group summaries ("5 new messages": the messages come one by one), empty ones
  private fun describe(notification: StatusBarNotification, rank: Rank): String? {
    val n = notification.notification
    if (notification.packageName == packageName) return null
    ringing(notification)?.let { own -> return call(notification, rank, own) }
    if (notification.isOngoing || !notification.isClearable) return null
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null

    val extras = n.extras
    var title = (extras.getCharSequence(Notification.EXTRA_TITLE) ?: extras.getCharSequence(Notification.EXTRA_TITLE_BIG))?.toString() ?: ""
    val lines = ArrayList<String>()
    var chatJson: JSONObject? = null
    val chat = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    if (chat != null && chat.messages.isNotEmpty()) {
      // A chat: its last 3 messages, with who wrote them in a group (for PCs before phase 4)
      chat.conversationTitle?.let { title = it.toString() }
      for (message in chat.messages.takeLast(3)) {
        val text = message.text?.toString() ?: continue
        val who = (message.person ?: chat.user).name
        lines.add(if (chat.isGroupConversation && who != null) "$who: $text" else text)
      }
      // And all its messages (Rust keeps the newest that fit): `from` = who wrote it, none = you.
      // Your own have no sender (Google Messages) or the chat's user as sender (other apps).
      val me = chat.user
      val messages = JSONArray()
      for (message in chat.messages) {
        val text = message.text?.toString() ?: continue
        val person = message.person
        val mine = person == null || (person.key?.let { it == me.key } ?: (person.name?.toString() == me.name?.toString()))
        messages.put(JSONObject()
          .put("from", if (mine) JSONObject.NULL else person?.name?.toString() ?: "")
          .put("text", text)
          .put("time", message.timestamp))
      }
      // The conversation's id stays the same across notifications (none: this notification only)
      val id = (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) n.shortcutId else null) ?: notification.key
      chatJson = JSONObject().put("id", id).put("group", chat.isGroupConversation).put("messages", messages)
    } else {
      val inbox = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)
      if (inbox != null && inbox.isNotEmpty()) {
        inbox.takeLast(3).forEach { lines.add(it.toString()) }
      } else {
        (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.let { lines.add(it.toString()) }
      }
    }
    if (title.isBlank() && lines.all { it.isBlank() }) return null

    val app = notification.packageName
    val (name, icon) = nameAndIcon(app)
    val picture = try { png(n.getLargeIcon()?.loadDrawable(this)) } catch (error: Exception) { null }

    // Its own buttons the PC can press (at most 3, like Android): not the ones opening an app,
    // which Android blocks from the background (before Android 12 that can't be told: all sent)
    val buttons = JSONArray()
    n.actions?.forEachIndexed { index, action ->
      val intent = action.actionIntent
      val title = action.title?.toString()
      if (buttons.length() >= 3 || intent == null || title.isNullOrBlank()) return@forEachIndexed
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && intent.isActivity) return@forEachIndexed
      val reply = action.remoteInputs?.any { it.allowFreeFormInput } == true
      buttons.put(JSONObject().put("index", index).put("title", title).put("reply", reply))
    }

    return JSONObject()
      .put("key", notification.key)
      .put("app", app)
      .put("title", title)
      .put("lines", JSONArray(lines))
      // The small line at the top (Gmail: the account's address; the PC uses it to skip the
      // pop-up for mail SyncR's Mail already shows)
      .put("sub", extras.getCharSequence(Notification.EXTRA_SUB_TEXT)?.toString() ?: JSONObject.NULL)
      .put("time", if (n.`when` > 0) n.`when` else notification.postTime)
      .put("posted", notification.postTime)
      .put("picture", picture ?: JSONObject.NULL)
      .put("silent", rank.silent)
      .put("held", rank.held)
      .put("buttons", buttons)
      .put("chat", chatJson ?: JSONObject.NULL)
      .put("appName", name)
      .put("icon", icon ?: JSONObject.NULL)
      .toString()
  }

  private fun nameAndIcon(app: String) = apps.getOrPut(app) {
    val manager = packageManager
    val info = try { manager.getApplicationInfo(app, 0) } catch (error: Exception) { null }
    val name = info?.let { manager.getApplicationLabel(it).toString() } ?: app
    // An icon that can't be drawn must not hold back the app's notifications
    name to info?.let { try { png(manager.getApplicationIcon(it)) } catch (error: Exception) { null } }
  }

  // Is this a call ringing now: true = the phone's own, false = another app's (WhatsApp…), null =
  // not a ringing call (answered, one you're making, missed: sent like any other, or not at all).
  // An answered call's notification stays with the same key: it's then "not sent", so `hand` says
  // it's gone and the PC's card goes.
  private fun ringing(notification: StatusBarNotification): Boolean? {
    val n = notification.notification
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
    val own = notification.packageName in PHONE_APPS || notification.packageName == phoneApp
    val type = n.extras.getInt(CALL_TYPE, 0)
    val maybe = type != 0 || n.category == Notification.CATEGORY_CALL || (own && notification.isOngoing)
    if (!maybe) return null
    val rings = when (type) {
      1, 3 -> true
      2 -> false
      // Without Android's fields: it has a Decline, or it opens over the screen with no call on
      else -> decline(n) != null || (n.fullScreenIntent != null && !talking())
    }
    // For checking a phone or app that shows its calls another way: no name or number
    android.util.Log.i("SyncR", "Call notification: ${notification.packageName} type=$type category=${n.category} " +
      "ongoing=${notification.isOngoing} fullScreen=${n.fullScreenIntent != null} buttons=${n.actions?.map { it.title }} " +
      "decline=${decline(n) != null} person=${n.extras.containsKey(CALL_PERSON)} -> rings=$rings")
    return if (rings) own else null
  }

  // The default phone app
  private val phoneApp by lazy {
    try { getSystemService(TelecomManager::class.java)?.defaultDialerPackage } catch (error: Exception) { null }
  }

  private fun talking(): Boolean {
    val mode = getSystemService(AudioManager::class.java)?.mode
    return mode == AudioManager.MODE_IN_CALL || mode == AudioManager.MODE_IN_COMMUNICATION
  }

  // A ringing call as Rust reads it: who (the contact's name, else the number), their photo, and
  // Decline as its only button (none if it wasn't found: the PC then only shows who's calling)
  private fun call(notification: StatusBarNotification, rank: Rank, own: Boolean): String {
    val n = notification.notification
    @Suppress("DEPRECATION")
    val person = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) n.extras.getParcelable<android.os.Parcelable>(CALL_PERSON) as? Person else null
    val personName = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) person?.name?.toString() else null
    val title = personName?.takeIf { it.isNotBlank() } ?: n.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
    val picture = try {
      val photo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) person?.icon else null
      png((photo ?: n.getLargeIcon())?.loadDrawable(this))
    } catch (error: Exception) { null }
    val buttons = JSONArray()
    if (decline(n) != null) buttons.put(JSONObject().put("index", DECLINE).put("title", "Decline").put("reply", false))
    val (name, icon) = nameAndIcon(notification.packageName)
    return JSONObject()
      .put("key", notification.key)
      .put("app", notification.packageName)
      .put("title", title)
      .put("lines", JSONArray())
      .put("time", notification.postTime)
      .put("posted", notification.postTime)
      .put("picture", picture ?: JSONObject.NULL)
      .put("silent", rank.silent)
      .put("held", rank.held)
      .put("buttons", buttons)
      .put("call", JSONObject().put("own", own))
      .put("appName", name)
      .put("icon", icon ?: JSONObject.NULL)
      .toString()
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
