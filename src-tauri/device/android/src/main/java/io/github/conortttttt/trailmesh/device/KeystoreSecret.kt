package io.github.conortttttt.trailmesh.device

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The random secret that unlocks the Holochain keystore. On disk it exists only encrypted, under
 * an AES key held by the Android Keystore that cannot be exported from this phone.
 */
internal class KeystoreSecret(context: Context) {
    private val file = File(context.noBackupFilesDir, "keystore-secret")

    /** Never replaces a secret it cannot read: that would lock the user out of their identity. */
    @Synchronized
    fun getOrCreate(): String = if (file.exists()) decrypt(file.readBytes()) else create()

    private fun create(): String {
        val random = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val secret = Base64.encodeToString(random, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION).apply { init(Cipher.ENCRYPT_MODE, wrappingKey()) }
        val temporary = File(file.path + ".tmp")
        temporary.outputStream().use {
            it.write(cipher.iv + cipher.doFinal(secret.toByteArray()))
            it.fd.sync()
        }
        check(temporary.renameTo(file))
        return secret
    }

    private fun decrypt(stored: ByteArray): String {
        val key = keyStore().getKey(KEY_ALIAS, null) as SecretKey
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, stored, 0, IV_BYTES))
        return String(cipher.doFinal(stored, IV_BYTES, stored.size - IV_BYTES))
    }

    private fun wrappingKey(): SecretKey {
        (keyStore().getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER)
            .apply { init(spec) }
            .generateKey()
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

    private companion object {
        const val PROVIDER = "AndroidKeyStore"
        const val KEY_ALIAS = "trailmesh-keystore-secret"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
