package com.logiinx.syncr

import android.app.Activity
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

// The phone's version of Windows DPAPI (lib.rs, keystore): encrypts SyncR's stored secrets
// (secrets.ts) with the key in Android's Keystore (KeystoreBox.kt).
// Bytes travel as base64 both ways.

@InvokeArg
class SecretArgs {
  lateinit var data: String
}

@TauriPlugin
class KeystorePlugin(activity: Activity) : Plugin(activity) {
  private fun answer(invoke: Invoke, bytes: ByteArray) {
    invoke.resolve(JSObject().put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)))
  }

  @Command
  fun protect(invoke: Invoke) {
    try {
      val text = Base64.decode(invoke.parseArgs(SecretArgs::class.java).data, Base64.NO_WRAP)
      answer(invoke, KeystoreBox.seal(text))
    } catch (error: Exception) {
      invoke.reject("Android couldn't encrypt: $error")
    }
  }

  @Command
  fun unprotect(invoke: Invoke) {
    try {
      val data = Base64.decode(invoke.parseArgs(SecretArgs::class.java).data, Base64.NO_WRAP)
      answer(invoke, KeystoreBox.open(data))
    } catch (error: Exception) {
      invoke.reject("Android couldn't decrypt: $error")
    }
  }
}
