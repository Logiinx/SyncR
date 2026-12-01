package com.logiinx.syncr

import android.app.Activity
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// The phone's version of Windows DPAPI (lib.rs, keystore): encrypts SyncR's stored secrets
// (secrets.ts) with an AES key that Android's Keystore makes and keeps in the phone's secure
// hardware. The key can be used by SyncR but never read out, so a copy of SyncR's files is
// useless anywhere else. Usable while the phone is locked (phase 3 forwards notifications then).
// Uninstalling SyncR deletes the key with the data.
// Bytes travel as base64 both ways. Encrypted = 12 bytes IV + AES-GCM.

@InvokeArg
class SecretArgs {
  lateinit var data: String
}

@TauriPlugin
class KeystorePlugin(activity: Activity) : Plugin(activity) {
  private val alias = "syncr-secrets"
  private val transformation = "AES/GCM/NoPadding"

  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  // Made the first time something is saved; never made when only reading
  @Synchronized
  private fun key(create: Boolean): SecretKey {
    (store().getKey(alias, null) as SecretKey?)?.let { return it }
    if (!create) throw IllegalStateException("No key in the Keystore")
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  private fun answer(invoke: Invoke, bytes: ByteArray) {
    invoke.resolve(JSObject().put("data", Base64.encodeToString(bytes, Base64.NO_WRAP)))
  }

  @Command
  fun protect(invoke: Invoke) {
    try {
      val text = Base64.decode(invoke.parseArgs(SecretArgs::class.java).data, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(transformation)
      cipher.init(Cipher.ENCRYPT_MODE, key(true)) // Android picks a fresh random IV
      answer(invoke, cipher.iv + cipher.doFinal(text))
    } catch (error: Exception) {
      invoke.reject("Android couldn't encrypt: $error")
    }
  }

  @Command
  fun unprotect(invoke: Invoke) {
    try {
      val data = Base64.decode(invoke.parseArgs(SecretArgs::class.java).data, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(transformation)
      cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, data, 0, 12))
      answer(invoke, cipher.doFinal(data, 12, data.size - 12))
    } catch (error: Exception) {
      invoke.reject("Android couldn't decrypt: $error")
    }
  }
}
