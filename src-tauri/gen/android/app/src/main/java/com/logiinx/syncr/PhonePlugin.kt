package com.logiinx.syncr

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.graphics.Color
import android.provider.Settings
import android.view.View
import androidx.activity.result.ActivityResult
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.PermissionState
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

// The phone's side of the link with the PC (phoneLink.ts, phone_service.rs): what only Android
// knows. The phone's name, as set in Android's settings (e.g. "Galaxy Z Fold7"; the model code
// if none), shown on the PC. From Android 17 on, talking to devices on the home Wi-Fi needs
// "Nearby devices" allowed for SyncR: asked once, the first time the user pairs. And the pairing,
// kept by Android (PairingStore.kt) so the background parts can read it too (they save it too,
// through link_android.rs). And the notifications on the PC: notification access and battery
// (the first-time steps in Settings → PC). And notifications for links from the PC
// (PhoneClipboard.kt), asked from the same place. And Settings → PC's "Choose…" for files and a
// folder to send (FileTransfers.kt).

private const val LOCAL_NETWORK = "localNetwork"
private const val ALERTS = "alerts"
private const val ANDROID_17 = 37

@InvokeArg
class PurifierLinkArgs {
  var link: String? = null // JSON (vesync.ts tileLink), null removes it
}

@InvokeArg
class PurifierEntriesArgs {
  var app: Boolean? = null
  var shortcut: Boolean? = null
}

@InvokeArg
class BackgroundArgs {
  lateinit var color: String // "#rgb" or "#rrggbb"
  var animations = true
}

@InvokeArg
class LockArgs {
  var on = false
}

@InvokeArg
class SharedCardArgs {
  lateinit var id: String
}

@TauriPlugin(
  permissions = [
    Permission(strings = ["android.permission.ACCESS_LOCAL_NETWORK"], alias = LOCAL_NETWORK),
    Permission(strings = ["android.permission.POST_NOTIFICATIONS"], alias = ALERTS),
  ],
)
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
  init {
    SharedCards.onAdded = { PhoneLink.shared() }
  }

  @Command
  fun deviceName(invoke: Invoke) {
    val name = Settings.Global.getString(activity.contentResolver, Settings.Global.DEVICE_NAME)
    val answer = JSObject()
    answer.put("name", if (name.isNullOrBlank()) Build.MODEL else name)
    invoke.resolve(answer)
  }

  private fun allowed() = Build.VERSION.SDK_INT < ANDROID_17 || getPermissionState(LOCAL_NETWORK) == PermissionState.GRANTED

  private fun answer(invoke: Invoke) {
    val answer = JSObject()
    answer.put("allowed", allowed())
    invoke.resolve(answer)
  }

  // { allowed }: may SyncR talk to the PC on the Wi-Fi? Shows Android's question if not yet
  // (after two "Don't allow" Android no longer asks: then only its settings can, openSettings)
  @Command
  fun localNetwork(invoke: Invoke) {
    if (allowed()) return answer(invoke)
    requestPermissionForAlias(LOCAL_NETWORK, invoke, "localNetworkAnswer")
  }

  @PermissionCallback
  private fun localNetworkAnswer(invoke: Invoke) = answer(invoke)

  // SyncR's page in Android's settings (Permissions → Nearby devices)
  @Command
  fun openSettings(invoke: Invoke) {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
    activity.startActivity(intent)
    invoke.resolve()
  }

  // { access, battery, alerts }: SyncR may read notifications (so the link holds with SyncR
  // closed), Android leaves it alone in the background (battery "Unrestricted"), and SyncR may
  // show notifications (links from the PC)
  @Command
  fun notificationState(invoke: Invoke) {
    val answer = JSObject()
    answer.put("access", LinkReader.access(activity))
    answer.put("alerts", PhoneClipboard.alertsAllowed(activity))
    val power = activity.getSystemService(PowerManager::class.java)
    answer.put("battery", power?.isIgnoringBatteryOptimizations(activity.packageName) == true)
    invoke.resolve(answer)
  }

  // Android's notification access page: SyncR's own switch (Android 11+), else the list of apps
  @Command
  fun openNotificationAccess(invoke: Invoke) {
    val own = Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
      .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, ComponentName(activity, LinkReader::class.java).flattenToString())
    open(own, Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
    invoke.resolve()
  }

  // Android's question "Allow SyncR to send you notifications?" (Android 13+). Once Android no
  // longer asks (refused twice) or before Android 13 (a switch only): SyncR's notification page.
  // Answers when done; the page reads notificationState again.
  @Command
  fun allowAlerts(invoke: Invoke) {
    if (PhoneClipboard.alertsAllowed(activity)) return invoke.resolve()
    if (Build.VERSION.SDK_INT >= 33 && getPermissionState(ALERTS) != PermissionState.DENIED) {
      return requestPermissionForAlias(ALERTS, invoke, "alertsAnswer")
    }
    activity.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
    invoke.resolve()
  }

  @PermissionCallback
  private fun alertsAnswer(invoke: Invoke) = invoke.resolve()

  // Android's question "Let SyncR always run in the background?" (yes = Unrestricted), else
  // SyncR's App info (Battery is there)
  @Command
  fun openBattery(invoke: Invoke) {
    @android.annotation.SuppressLint("BatteryLife") // sideloaded, not on the Play Store
    val ask = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.fromParts("package", activity.packageName, null))
    open(ask, Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null)))
    invoke.resolve()
  }

  private fun open(intent: Intent, otherwise: Intent) {
    try {
      activity.startActivity(intent)
    } catch (error: Exception) {
      activity.startActivity(otherwise)
    }
  }

  // Android's file picker (several files) / folder picker: what's picked goes to the PC like a
  // Share (FileTransfers.kt). Answers once the picker closed (cancelled: nothing happens).
  @Command
  fun pickFiles(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
      .addCategory(Intent.CATEGORY_OPENABLE)
      .setType("*/*")
      .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
    startActivityForResult(invoke, intent, "filesPicked")
  }

  @ActivityCallback
  private fun filesPicked(invoke: Invoke, result: ActivityResult) {
    val data = result.data
    if (result.resultCode == Activity.RESULT_OK && data != null) {
      val clip = data.clipData
      val uris = if (clip != null) (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } else listOfNotNull(data.data)
      if (uris.isNotEmpty()) FileTransfers.picked(activity, uris, null)
    }
    invoke.resolve()
  }

  @Command
  fun pickFolder(invoke: Invoke) {
    startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "folderPicked")
  }

  @ActivityCallback
  private fun folderPicked(invoke: Invoke, result: ActivityResult) {
    val tree = result.data?.data
    if (result.resultCode == Activity.RESULT_OK && tree != null) FileTransfers.picked(activity, emptyList(), tree)
    invoke.resolve()
  }

  // { pairing }: the stored pairing (JSON), null if not paired
  @Command
  fun pairing(invoke: Invoke) {
    val answer = JSObject()
    answer.put("pairing", PairingStore.read(activity) ?: org.json.JSONObject.NULL)
    invoke.resolve(answer)
  }

  // The air purifier's sign-in copy for the quick settings tile (PurifierStore.kt)
  @Command
  fun purifierLink(invoke: Invoke) {
    try {
      PurifierStore.write(activity, invoke.parseArgs(PurifierLinkArgs::class.java).link)
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject(error.message ?: "purifier")
    }
  }

  // { app, shortcut }: the mini remote's own app installed, its shortcut offered (PurifierApp.kt).
  // With one of them given: changes it first (app: answers once Android's question is answered)
  private val purifierApp by lazy { PurifierApp(activity) }

  @Command
  fun purifierEntries(invoke: Invoke) {
    val answer = { failed: String? ->
      if (failed != null) invoke.reject(failed)
      else invoke.resolve(JSObject().put("app", purifierApp.installed).put("shortcut", purifierApp.shortcutOn))
    }
    try {
      val args = invoke.parseArgs(PurifierEntriesArgs::class.java)
      args.shortcut?.let { purifierApp.shortcutOn = it }
      when (args.app) {
        null, purifierApp.installed -> answer(null)
        true -> purifierApp.install(answer)
        false -> purifierApp.remove(answer)
      }
    } catch (error: Exception) {
      answer(error.message ?: "purifier entries")
    }
  }

  // { cards: [{ id, at, text, title }] }: texts shared to the Board, waiting for their card
  // (SharedCards.kt)
  @Command
  fun sharedCards(invoke: Invoke) {
    try {
      invoke.resolve(JSObject().put("cards", SharedCards.waiting(activity)))
    } catch (error: Exception) {
      invoke.reject(error.message ?: "shared cards")
    }
  }

  // { id }: that one's card is saved, it no longer waits
  @Command
  fun sharedCardSaved(invoke: Invoke) {
    try {
      SharedCards.remove(activity, invoke.parseArgs(SharedCardArgs::class.java).id)
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject(error.message ?: "shared card")
    }
  }

  // { on, supported, screenLock }: the fingerprint lock (AppLock.kt)
  private fun answerLock(invoke: Invoke, lock: AppLock) {
    invoke.resolve(JSObject().put("on", lock.on).put("supported", AppLock.supported).put("screenLock", lock.screenLock))
  }

  @Command
  fun lockState(invoke: Invoke) = answerLock(invoke, (activity as MainActivity).lock)

  // Answers once SyncR isn't covered by the lock (at once without one)
  @Command
  fun lockOpen(invoke: Invoke) {
    activity.runOnUiThread { (activity as MainActivity).lock.onceOpen { invoke.resolve() } }
  }

  // Android asks for the fingerprint first; the answer says how the lock is afterwards
  @Command
  fun lockTurn(invoke: Invoke) {
    val on = invoke.parseArgs(LockArgs::class.java).on
    val lock = (activity as MainActivity).lock
    activity.runOnUiThread { lock.turn(on) { answerLock(invoke, lock) } }
  }

  // { shown }: the keyboard is there, also a floating one, which takes no room (phoneKeyboard.ts)
  @Command
  fun keyboardShown(invoke: Invoke) {
    activity.runOnUiThread {
      val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
      invoke.resolve(JSObject().put("shown", insets?.isVisible(WindowInsetsCompat.Type.ime()) ?: false))
    }
  }

  // The page's background color, painted behind the phone's bars and kept (MainActivity.kt), with
  // Settings → Animations
  @Command
  fun backgroundColor(invoke: Invoke) {
    val look = invoke.parseArgs(BackgroundArgs::class.java)
    saveAnimations(activity, look.animations)
    val text = look.color.trim()
    val long = if (text.length == 4) "#" + text.drop(1).map { "$it$it" }.joinToString("") else text
    val color = try {
      Color.parseColor(long)
    } catch (error: IllegalArgumentException) {
      return invoke.reject("color")
    }
    saveBackground(activity, color)
    activity.runOnUiThread { activity.findViewById<View>(android.R.id.content).setBackgroundColor(color) }
    invoke.resolve()
  }
}
