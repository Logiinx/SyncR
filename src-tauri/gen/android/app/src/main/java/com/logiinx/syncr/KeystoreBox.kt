package com.logiinx.syncr

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// SyncR's AES key in Android's Keystore: made and kept in the phone's secure hardware, usable by
// SyncR but never readable, so a copy of SyncR's files is useless anywhere else. Usable while the
// phone is locked (phase 3 forwards notifications then), from the page (KeystorePlugin.kt) and
// from the parts that run without it (PairingStore.kt). Uninstalling SyncR deletes the key.
// Encrypted = 12 bytes IV + AES-GCM.
object KeystoreBox {
  private const val ALIAS = "syncr-secrets"
  private const val TRANSFORMATION = "AES/GCM/NoPadding"

  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  // Made the first time something is saved; never made when only reading
  @Synchronized
  private fun key(create: Boolean): SecretKey {
    (store().getKey(ALIAS, null) as SecretKey?)?.let { return it }
    if (!create) throw IllegalStateException("No key in the Keystore")
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build()
    )
    return generator.generateKey()
  }

  fun seal(bytes: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key(true)) // Android picks a fresh random IV
    return cipher.iv + cipher.doFinal(bytes)
  }

  fun open(data: ByteArray): ByteArray {
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, data, 0, 12))
    return cipher.doFinal(data, 12, data.size - 12)
  }
}
