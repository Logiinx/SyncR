package com.logiinx.syncr

import android.app.Activity
import android.app.DownloadManager
import android.content.Intent
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File

// Open or Show on a "received" notification (FileTransfers.kt), shows nothing itself. Open: the
// file in the app Android picks (several, or a folder: the save folder). Show: the save folder
// in the phone's file manager (Samsung's My Files, else Android's Files, else the Downloads
// list). Gone since: "Couldn't open it: moved or deleted?".
class OpenReceived : Activity() {
  companion object {
    const val PATHS = "paths"
    const val FOLDER = "folder"
    const val SHOW = "show"
    const val NOTIFICATION = "notification"
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val paths = intent.getStringArrayListExtra(PATHS).orEmpty()
    val folder = intent.getStringExtra(FOLDER).orEmpty()
    FileTransfers.dismiss(this, intent.getIntExtra(NOTIFICATION, 0))
    val one = paths.singleOrNull()?.let { File(it) }
    val opened = when {
      !intent.getBooleanExtra(SHOW, false) && one != null && one.isFile -> openFile(one)
      paths.isNotEmpty() && paths.none { File(it).exists() } -> false
      else -> showFolder(File(folder))
    }
    if (!opened) Toast.makeText(this, R.string.files_not_opened, Toast.LENGTH_SHORT).show()
    finish()
  }

  private fun openFile(file: File): Boolean {
    val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
    val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase()) ?: "*/*"
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return tryStart(view) || showFolder(file.parentFile ?: return false)
  }

  private fun showFolder(folder: File): Boolean {
    if (!folder.isDirectory) return false
    val storage = Environment.getExternalStorageDirectory().absolutePath
    val inside = folder.absolutePath.removePrefix(storage).trimStart('/')
    val samsung = Intent("samsung.myfiles.intent.action.LAUNCH_MY_FILES")
      .putExtra("samsung.myfiles.intent.extra.START_PATH", folder.absolutePath)
    val document = DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:$inside")
    val files = Intent(Intent.ACTION_VIEW).setDataAndType(document, DocumentsContract.Document.MIME_TYPE_DIR)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return tryStart(samsung) || tryStart(files) || tryStart(Intent(DownloadManager.ACTION_VIEW_DOWNLOADS))
  }

  private fun tryStart(intent: Intent): Boolean = try {
    startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  } catch (error: Exception) {
    false
  }
}
