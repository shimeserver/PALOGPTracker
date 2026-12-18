package com.palow.palogptracker

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.IOException

class UpdateArtifactTest {
  @get:Rule val folder = TemporaryFolder()

  private val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  private val artifact = UpdateArtifact("2.1.0", 3, digest)

  private fun client(redirect: String, status: Int = 200): OkHttpClient =
    UpdateArtifact.client().newBuilder().addInterceptor { chain ->
      val req = chain.request()
      val res = Response.Builder().request(req).protocol(Protocol.HTTP_1_1).message("test")
      if (req.url.host == "github.com") {
        res.code(302).header("Location", redirect).body("".toResponseBody())
      } else res.code(status).body("abc".toResponseBody())
      res.build()
    }.build()

  @Test fun acceptsReleaseCdnOnlyAndDetectsCacheTampering() {
    val file = folder.newFile()
    val values = mutableListOf<Int>()
    assertEquals("https://github.com/shimeserver/PALOGPTracker/releases/download/v2.1.0/PALOGPTracker-v2.1.0.apk", artifact.url)
    artifact.download(client("https://release-assets.githubusercontent.com/example"), file) { values.add(it) }
    assertEquals(100, values.last())
    artifact.verifyFile(file)
    file.writeText("abd")
    assertThrows(UpdateArtifact.Invalid::class.java) { artifact.verifyFile(file) }
    file.delete()
    assertThrows(UpdateArtifact.Invalid::class.java) { artifact.verifyFile(file) }
  }

  @Test fun rejectsIncompleteOrOversizedBodiesEvenWithoutContentLength() {
    listOf("", "ab", "abcd", "xyz").forEach {
      assertThrows(UpdateArtifact.Invalid::class.java) { artifact.checkStream(it.byteInputStream()) }
    }
    assertThrows(IOException::class.java) {
      artifact.download(client("https://objects.githubusercontent.com/example", 206), folder.newFile()) {}
    }
  }

  @Test fun rejectsUntrustedRedirects() {
    for (url in listOf("http://release-assets.githubusercontent.com/path",
      "https://release-assets.githubusercontent.com.example.org/path",
      "https://example.org@objects.githubusercontent.com/file",
      "https://objects.githubusercontent.com:444/file", "/somewhere")) {
      assertThrows(UpdateArtifact.Invalid::class.java) { artifact.download(client(url), folder.newFile()) {} }
    }
  }

  @Test fun rejectsDangerousMetadataBeforeAccessingFiles() {
    listOf("latest", "../2.1.0", "2.1.0-rc.1", "2.01.0", "1.0.0?url=https://example.org").forEach {
      assertThrows(IllegalArgumentException::class.java) { UpdateArtifact(it, 3, digest) }
    }
    assertThrows(IllegalArgumentException::class.java) { UpdateArtifact("1.2.3", 268435457, digest) }
    assertThrows(IllegalArgumentException::class.java) { UpdateArtifact("1.2.3", 3, "../../") }
  }
}
