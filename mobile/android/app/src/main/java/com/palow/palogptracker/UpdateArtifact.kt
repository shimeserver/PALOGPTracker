package com.palow.palogptracker

import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.InputStream
import java.io.IOException
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

// The bridge accepts release metadata, never an arbitrary URL or filesystem path.
internal class UpdateArtifact(val version: String, val bytes: Long, val sha256: String) {
  init {
    require(Regex("""(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}""").matches(version))
    require(bytes in 1L..268435456L && Regex("[0-9a-f]{64}").matches(sha256))
  }

  val url = "https://github.com/shimeserver/PALOGPTracker/releases/download/v$version/PALOGPTracker-v$version.apk"

  class Invalid : IOException()
  class Cancelled : IOException()

  // Enforce the limit even when the server sends a chunked response without Content-Length.
  internal fun checkStream(input: InputStream, output: OutputStream? = null,
                           onProgress: (Int) -> Unit = {}) {
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    var read = 0L
    var last = -1
    while (true) {
      val n = input.read(buffer)
      if (n == -1) break
      read += n
      if (read > bytes) throw Invalid()
      digest.update(buffer, 0, n)
      output?.write(buffer, 0, n)
      val percent = (read * 100 / bytes).toInt()
      if (percent != last) {
        onProgress(percent)
        last = percent
      }
    }
    val actual = digest.digest().joinToString("") { "%02x".format(it) }
    if (read != bytes || actual != sha256) throw Invalid()
  }

  fun verifyFile(file: File) {
    if (!file.isFile || file.length() != bytes) throw Invalid()
    file.inputStream().use { checkStream(it) }
  }

  fun download(client: OkHttpClient, target: File, onProgress: (Int) -> Unit) {
    var request = Request.Builder().url(url).header("Accept", "application/octet-stream").build()
    for (hop in 0..4) {
      client.newCall(request).execute().use { response ->
        if (response.isRedirect) {
          val location = response.header("Location") ?: throw Invalid()
          val next = request.url.resolve(location) ?: throw Invalid()
          if (!next.isHttps || next.port != 443 || next.username.isNotEmpty() || next.password.isNotEmpty() ||
            next.host !in setOf("release-assets.githubusercontent.com", "objects.githubusercontent.com")) throw Invalid()
          request = request.newBuilder().url(next).build()
        } else {
          if (response.code != 200) throw IOException()
          val body = response.body ?: throw IOException()
          if (body.contentLength() != -1L && body.contentLength() != bytes) throw Invalid()
          target.outputStream().use { checkStream(body.byteStream(), it, onProgress) }
          return
        }
      }
    }
    throw Invalid()
  }

  companion object {
    fun client(): OkHttpClient = OkHttpClient.Builder()
      .followRedirects(false).followSslRedirects(false)
      .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
      .callTimeout(10, TimeUnit.MINUTES).build()
  }
}
