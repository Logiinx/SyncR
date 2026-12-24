package com.logiinx.syncr

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.text.format.Formatter
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

// Files with the PC (phone_files.rs, through link_android.rs, which calls `event`, `downloads` and
// `open` by name). Sending: Share (ShareToPc.kt) or a picker in Settings → PC (PhonePlugin.kt)
// hands over what was chosen; TransferService.kt lists it here and gives the list to Rust
// (PhoneLink.sendFiles). Receiving: Rust fetches the PC's files into Download/SyncR by itself.
// Every transfer's events come here: while one runs, TransferService keeps SyncR going (screen
// off too) and shows the progress notification with Cancel, once a transfer has run 1 s. Then:
// received = a notification (tap or Open opens it, Show the folder); sent = Android's bubble
// (SyncR not on screen; its row says it otherwise); failed, or some files couldn't be read = a notification that stays.
// Notifications off: transfers still work, nothing shows.
object FileTransfers {
  private const val PROGRESS = "transfers" // channel: the progress notification
  private const val DONE = "files" // channel: received, not sent, not received
  private const val ID = 1 // the progress notification (TransferService's)
  private const val SHOW_AFTER = 1000L // a transfer shows once it has run that long
  private const val EVERY = 500L // the progress notification changes at most that often
  private const val COPIES = "sending" // cache folder: files that had to be copied first (source)

  private val main = Handler(Looper.getMainLooper())
  private val work = Executors.newSingleThreadExecutor()

  // `one`: a single file or folder (its name is the title), else `files` files
  private class Transfer(val id: Long, val out: Boolean, val title: String, val one: Boolean, val files: Int) {
    val since = SystemClock.elapsedRealtime()
    var done = 0L
    var total = 0L
    var moving = false // progress came: shown ahead of waiting ones
  }

  // All on Android's main thread
  private val running = LinkedHashMap<Long, Transfer>()
  private var preparing = 0 // sends being listed, not yet handed to Rust
  private var lastShown = 0L
  private var refreshQueued = false
  private var serviceAsked = false
  private var app: Context? = null

  // Called by Rust (any thread): one transfer's event, as JSON (phone_files.rs). Returns at once.
  @JvmStatic
  fun event(context: Context, json: String) {
    val app = context.applicationContext
    main.post {
      try {
        handle(app, JSONObject(json))
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "File transfer event not handled", error)
      }
    }
  }

  // Called by Rust: the phone's Download folder (the PC's files go into Download/SyncR)
  @JvmStatic
  fun downloads(): String = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).absolutePath

  // Called by Rust when a listed file's turn comes: opens its content:// address for reading and
  // hands over the file descriptor (Rust then owns it), -1 if Android can't
  @JvmStatic
  fun open(context: Context, address: String): Int = try {
    context.contentResolver.openFileDescriptor(Uri.parse(address), "r")?.detachFd() ?: -1
  } catch (error: Exception) {
    android.util.Log.w("SyncR", "File to send not opened", error)
    -1
  }

  // Share's files: TransferService gets Android's permission to read them (it lasts while the
  // service runs, so Share can close at once), then lists and sends them
  @JvmStatic
  fun share(context: Context, uris: List<Uri>) = start(context, uris, null, grant = true)

  // A picker's choice (Settings → PC): its permission is kept until no transfer is left
  @JvmStatic
  fun picked(context: Context, uris: List<Uri>, tree: Uri?) {
    for (uri in uris + listOfNotNull(tree)) {
      try {
        context.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (error: SecurityException) {
        // not keepable: read while SyncR is open
      }
    }
    start(context, uris, tree, grant = false)
  }

  private fun start(context: Context, uris: List<Uri>, tree: Uri?, grant: Boolean) {
    val app = context.applicationContext
    this.app = app
    preparing++
    val intent = Intent(app, TransferService::class.java)
    if (uris.isNotEmpty()) {
      val clip = ClipData.newRawUri(null, uris[0])
      uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
      intent.clipData = clip
      if (grant) intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    tree?.let { intent.putExtra(TransferService.TREE, it.toString()) }
    try {
      serviceAsked = true
      // the context that holds Share's permission passes it on
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
    } catch (error: Exception) {
      android.util.Log.w("SyncR", "Transfer service not started", error)
      serviceAsked = false
      prepare(app, uris, tree)
    }
  }

  // TransferService: lists what was chosen and hands it to Rust (on a worker thread)
  fun prepare(context: Context, uris: List<Uri>, tree: Uri?) {
    work.execute {
      var id = 0L
      try {
        val list = list(context, uris, tree)
        if (list.length() > 0) {
          PhoneLink.start(context)
          id = PhoneLink.sendFiles(list.toString())
        }
      } catch (error: Exception) {
        android.util.Log.e("SyncR", "Files to send not listed", error)
      }
      main.post {
        if (id == 0L) Toast.makeText(context, R.string.clip_empty, Toast.LENGTH_SHORT).show()
        preparing--
        refresh(context)
      }
    }
  }

  // TransferService started: its notification now (Android wants one at once; it only shows
  // once a transfer has run 1 s, or after Android's own 10 s wait)
  fun foreground(service: TransferService) {
    app = service.applicationContext
    serviceAsked = false
    service.show(ID, notification(service))
    refresh(service.applicationContext)
  }

  // Cancel in the progress notification (main thread). SyncR was closed since (the transfer
  // ended with it): nothing to stop.
  fun cancel(id: Long) {
    if (running.containsKey(id)) PhoneLink.cancelFiles(id)
  }

  fun serviceGone() {
    serviceAsked = false
  }

  private fun handle(context: Context, event: JSONObject) {
    app = context
    val id = event.getLong("id")
    val out = event.optBoolean("out")
    when (event.optString("what")) {
      "queued" -> {
        val batch = event.optJSONObject("batch")
        running[id] = Transfer(id, out, title(context, batch), batch?.optLong("count") == 1L, batch?.optInt("files") ?: 0)
        if (!out) keepGoing(context)
      }
      "progress" -> running[id]?.let {
        it.done = event.optLong("done")
        it.total = event.optLong("total")
        it.moving = true
      }
      "done", "failed" -> ended(context, running.remove(id), event)
    }
    refresh(context)
  }

  // The PC's files come in: the service keeps SyncR going. Android may refuse to start it from
  // the background (battery not "Unrestricted"): the transfer runs anyway, its notification
  // posted without the service.
  private fun keepGoing(context: Context) {
    if (TransferService.running != null || serviceAsked) return
    try {
      serviceAsked = true
      val intent = Intent(context, TransferService::class.java)
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
    } catch (error: Exception) {
      serviceAsked = false
      android.util.Log.w("SyncR", "Transfer service not started from the background", error)
    }
  }

  // The progress notification follows the transfers, at most every EVERY ms; nothing left: gone
  private fun refresh(context: Context) {
    if (running.isEmpty() && preparing == 0) return stop(context)
    val now = SystemClock.elapsedRealtime()
    val oldest = running.values.minOfOrNull { it.since } ?: return
    val wait = maxOf(oldest + SHOW_AFTER - now, lastShown + EVERY - now)
    if (wait > 0) return later(wait)
    lastShown = now
    if (PhoneClipboard.alertsAllowed(context)) post(context, notification(context))
  }

  @android.annotation.SuppressLint("MissingPermission") // checked by alertsAllowed
  private fun post(context: Context, notification: Notification) =
    NotificationManagerCompat.from(context).notify(ID, notification)

  private fun later(delay: Long) {
    if (refreshQueued) return
    refreshQueued = true
    main.postDelayed({
      refreshQueued = false
      app?.let { refresh(it) }
    }, delay)
  }

  private fun stop(context: Context) {
    TransferService.running?.finish()
    NotificationManagerCompat.from(context).cancel(ID)
    lastShown = 0L
    File(context.cacheDir, COPIES).deleteRecursively()
    // the pickers' kept permissions (SyncR keeps no others)
    for (kept in context.contentResolver.persistedUriPermissions) {
      try {
        context.contentResolver.releasePersistableUriPermission(kept.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (error: SecurityException) {
      }
    }
  }

  private fun channels(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = context.getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(NotificationChannel(PROGRESS, context.getString(R.string.files_progress_channel), NotificationManager.IMPORTANCE_LOW))
    manager.createNotificationChannel(NotificationChannel(DONE, context.getString(R.string.files_done_channel), NotificationManager.IMPORTANCE_LOW))
  }

  // The one moving first, else the oldest
  private fun lead(): Transfer? = running.values.firstOrNull { it.moving } ?: running.values.firstOrNull()

  private fun size(context: Context, bytes: Long) = Formatter.formatShortFileSize(context, bytes)

  // "photo.jpg", or "3 files"
  private fun title(context: Context, batch: JSONObject?): String {
    val items = batch?.optJSONArray("items")
    if (batch?.optLong("count") == 1L && items != null && items.length() > 0) return items.getString(0)
    val files = batch?.optInt("files") ?: 0
    return context.resources.getQuantityString(R.plurals.files_count, files, files)
  }

  private fun pc(context: Context) = PairingStore.pcName(context)

  private fun notification(context: Context): Notification {
    channels(context)
    val lead = lead()
    val builder = NotificationCompat.Builder(context, PROGRESS)
      .setSmallIcon(if (lead?.out == false) R.drawable.ic_download else R.drawable.ic_upload)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED)
    if (lead == null) {
      return builder.setContentTitle(context.getString(R.string.files_preparing)).setProgress(0, 0, true).build()
    }
    val where = context.getString(if (lead.out) R.string.files_sending else R.string.files_receiving, pc(context))
    val how = if (lead.total > 0) context.getString(R.string.files_of, size(context, lead.done), size(context, lead.total))
      else context.getString(R.string.files_waiting)
    builder.setContentTitle(lead.title).setContentText("$where · $how")
    if (lead.total > 0) builder.setProgress(1000, (lead.done * 1000 / lead.total).toInt(), false)
    else builder.setProgress(0, 0, true)
    if (running.size > 1) builder.setSubText("+${running.size - 1}")
    val cancel = Intent(context, CancelTransfer::class.java).putExtra(CancelTransfer.ID, lead.id)
    val tap = PendingIntent.getBroadcast(context, 0, cancel, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    builder.addAction(0, context.getString(R.string.files_cancel), tap)
    return builder.build()
  }

  // A transfer ended: what the user sees (cancelled here: nothing, its row is gone)
  private fun ended(context: Context, transfer: Transfer?, event: JSONObject) {
    val out = event.optBoolean("out")
    val title = transfer?.title ?: context.resources.getQuantityString(R.plurals.files_count, 1, 1)
    val reason = event.optString("reason")
    if (reason == "cancelled") return
    if (event.optString("what") == "done") {
      if (out && event.optInt("missed") > 0) {
        announce(context, event.getLong("id"), title, partly(context, R.string.files_sent_partly, transfer?.files ?: 0, event), R.drawable.ic_alert, null)
      } else if (out) {
        val files = transfer?.files ?: 0
        val text = if (transfer?.one != false) context.getString(R.string.files_sent, title, pc(context))
          else context.resources.getQuantityString(R.plurals.files_sent_many, files, files, pc(context))
        if (!MainActivity.onScreen) Toast.makeText(context, text, Toast.LENGTH_SHORT).show()
      } else {
        received(context, event.getLong("id"), title, transfer?.files ?: 0, event)
      }
      return
    }
    val line = if (out) notSent(context, reason, event.optString("name")) else notReceived(context, reason)
    announce(context, event.getLong("id"), title, line, R.drawable.ic_alert, null)
  }

  // "32 of 33 sent: couldn't read photo.jpg" ("... photo.jpg and 2 more")
  private fun partly(context: Context, line: Int, files: Int, event: JSONObject): String {
    val missed = event.optInt("missed")
    val first = event.optString("name")
    val names = if (missed > 1) context.resources.getQuantityString(R.plurals.files_and_more, missed - 1, first, missed - 1) else first
    return context.getString(line, files - missed, files, names)
  }

  private fun notSent(context: Context, reason: String, name: String): String {
    val pc = pc(context)
    return when (reason) {
      "cancelled-there" -> context.getString(R.string.files_not_sent_cancelled, pc)
      "unreadable" -> if (name.isNotEmpty() && name != "null") context.getString(R.string.files_not_sent_unreadable, name)
        else context.getString(R.string.files_not_sent_unreadable_one)
      "full" -> context.getString(R.string.files_not_sent_full, pc)
      "not-saved" -> context.getString(R.string.files_not_sent_not_saved, pc)
      "not-connected" -> context.getString(R.string.files_not_sent_not_connected, pc)
      "no-answer" -> context.getString(R.string.files_not_sent_no_answer, pc)
      else -> context.getString(R.string.files_not_sent_lost)
    }
  }

  private fun notReceived(context: Context, reason: String): String = when (reason) {
    "cancelled-there" -> context.getString(R.string.files_not_received_cancelled, pc(context))
    "full" -> context.getString(R.string.files_not_received_full)
    "not-saved" -> context.getString(R.string.files_not_received_not_saved)
    "not-sent" -> context.getString(R.string.files_not_received_not_sent, pc(context))
    else -> context.getString(R.string.files_not_received_lost)
  }

  // "Received in Download/SyncR · 18 MB": tap or Open opens it (the folder for several), Show
  // opens the folder
  private fun received(context: Context, id: Long, title: String, files: Int, event: JSONObject) {
    val items = event.optJSONArray("items") ?: JSONArray()
    val paths = ArrayList((0 until items.length()).map { items.getString(it) })
    val folder = event.optString("folder")
    val line = if (event.optInt("missed") > 0) partly(context, R.string.files_received_partly, files, event)
      else context.getString(R.string.files_received, "Download/SyncR", size(context, event.optLong("bytes")))
    fun action(show: Boolean, code: Int): PendingIntent {
      val intent = Intent(context, OpenReceived::class.java)
        .putStringArrayListExtra(OpenReceived.PATHS, paths)
        .putExtra(OpenReceived.FOLDER, folder)
        .putExtra(OpenReceived.SHOW, show)
        .putExtra(OpenReceived.NOTIFICATION, id.toInt())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    val open = action(false, id.toInt() * 2)
    val show = action(true, id.toInt() * 2 + 1)
    announce(context, id, title, line, R.drawable.ic_download, open) {
      it.addAction(0, context.getString(R.string.files_open), open)
      it.addAction(0, context.getString(R.string.files_show), show)
    }
  }

  @android.annotation.SuppressLint("MissingPermission") // checked by alertsAllowed
  private fun announce(context: Context, id: Long, title: String, line: String, icon: Int, tap: PendingIntent?, more: (NotificationCompat.Builder) -> Unit = {}) {
    if (!PhoneClipboard.alertsAllowed(context)) return
    channels(context)
    val builder = NotificationCompat.Builder(context, DONE)
      .setSmallIcon(icon)
      .setContentTitle(title)
      .setContentText(line)
      .setStyle(NotificationCompat.BigTextStyle().bigText(line))
      .setAutoCancel(true)
    tap?.let { builder.setContentIntent(it) }
    more(builder)
    NotificationManagerCompat.from(context).notify(DONE, id.toInt(), builder.build())
  }

  // The notification of a received transfer (Open or Show used it)
  fun dismiss(context: Context, id: Int) = NotificationManagerCompat.from(context).cancel(DONE, id)

  // What was chosen, as Rust wants it (`Listed`, file_transfer.rs): files by their name, a folder
  // with everything inside it ("Trip/day 1/a.jpg"), parents before what they hold
  private fun list(context: Context, uris: List<Uri>, tree: Uri?): JSONArray {
    val list = JSONArray()
    val used = HashSet<String>()
    for (uri in uris) {
      val (name, given) = describe(context, uri)
      val (from, size) = source(context, uri, given)
      list.put(JSONObject().put("path", unique(clean(name), used)).put("from", from).put("size", size))
    }
    if (tree != null) {
      val root = DocumentsContract.getTreeDocumentId(tree)
      val name = describe(context, DocumentsContract.buildDocumentUriUsingTree(tree, root)).first
      walk(context, tree, root, unique(clean(name), used), list)
    }
    return list
  }

  private fun describe(context: Context, uri: Uri): Pair<String, Long> {
    var name: String? = null
    var size = 0L
    try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
        if (it.moveToFirst()) {
          name = it.getString(0)
          if (!it.isNull(1)) size = it.getLong(1)
        }
      }
    } catch (error: Exception) {
      android.util.Log.w("SyncR", "File to send not described", error)
    }
    return Pair(name ?: uri.lastPathSegment?.substringAfterLast('/') ?: "file", size)
  }

  // Where Rust reads a file from, and its real size. Rust sends exactly that many bytes, and the
  // size an app gives (`given`) can be missing or wrong: a missing one would arrive as an empty
  // file. An app that streams its file (no size until read) gets it copied into the cache first,
  // removed once no transfer is left. Can't be read: no address, so the send says so.
  private fun source(context: Context, uri: Uri, given: Long): Pair<String, Long> {
    try {
      context.contentResolver.openFileDescriptor(uri, "r")?.use { file ->
        if (file.statSize >= 0) return Pair(uri.toString(), file.statSize)
        val folder = File(context.cacheDir, COPIES).apply { mkdirs() }
        val copy = File.createTempFile("file", null, folder)
        ParcelFileDescriptor.AutoCloseInputStream(file).use { from -> copy.outputStream().use { from.copyTo(it) } }
        return Pair(copy.path, copy.length())
      }
    } catch (error: Exception) {
      android.util.Log.w("SyncR", "File to send not measured", error)
    }
    return Pair(if (given > 0) uri.toString() else "", given)
  }

  private fun walk(context: Context, tree: Uri, folder: String, path: String, list: JSONArray) {
    list.put(JSONObject().put("path", path))
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder)
    val columns = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE,
    )
    class Child(val id: String, val name: String, val folder: Boolean, val size: Long)
    val found = ArrayList<Child>()
    context.contentResolver.query(children, columns, null, null, null)?.use {
      while (it.moveToNext()) {
        val name = clean(it.getString(1) ?: continue)
        val isFolder = it.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR
        found.add(Child(it.getString(0), name, isFolder, if (it.isNull(3)) 0L else it.getLong(3)))
      }
    }
    val used = HashSet<String>()
    for (child in found.sortedBy { it.name.lowercase() }) {
      val childPath = "$path/${unique(child.name, used)}"
      if (child.folder) {
        walk(context, tree, child.id, childPath, list)
        continue
      }
      // Opened now only without a size: a folder can hold thousands of files
      val uri = DocumentsContract.buildDocumentUriUsingTree(tree, child.id)
      val (from, size) = if (child.size > 0) Pair(uri.toString(), child.size) else source(context, uri, 0L)
      list.put(JSONObject().put("path", childPath).put("from", from).put("size", size))
    }
  }

  // No '/' inside a name (it separates folders)
  private fun clean(name: String) = name.replace('/', '_').ifBlank { "file" }

  // Two shared files both called "image.jpg": the second goes as "image (2).jpg"
  private fun unique(name: String, used: HashSet<String>): String {
    var candidate = name
    var number = 2
    while (!used.add(candidate.lowercase())) {
      val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
      candidate = "${name.substring(0, dot)} ($number)${name.substring(dot)}"
      number++
    }
    return candidate
  }
}
