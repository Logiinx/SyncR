package com.logiinx.syncr

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import app.tauri.PermissionState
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
// kept by Android (PairingStore.kt) so the background parts can read it too.

private const val LOCAL_NETWORK = "localNetwork"
private const val ANDROID_17 = 37

@InvokeArg
class PairingArgs {
  var pairing: String? = null
}

@TauriPlugin(permissions = [Permission(strings = ["android.permission.ACCESS_LOCAL_NETWORK"], alias = LOCAL_NETWORK)])
class PhonePlugin(private val activity: Activity) : Plugin(activity) {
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

  // { pairing }: the stored pairing (JSON), null if not paired
  @Command
  fun pairing(invoke: Invoke) {
    val answer = JSObject()
    answer.put("pairing", PairingStore.read(activity) ?: org.json.JSONObject.NULL)
    invoke.resolve(answer)
  }

  // Saves the pairing (JSON), or removes it (null)
  @Command
  fun savePairing(invoke: Invoke) {
    try {
      PairingStore.write(activity, invoke.parseArgs(PairingArgs::class.java).pairing)
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject("Android couldn't save the pairing: $error")
    }
  }
}
