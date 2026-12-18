package com.palow.palogptracker

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.common.LifecycleState
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.util.concurrent.Executors

class UpdateFileProvider : FileProvider()

class AppUpdatePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(AppUpdateModule(reactContext))
  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class AppUpdateModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  private val worker = Executors.newSingleThreadExecutor()
  private val folder = File(ctx.cacheDir, "app-updates")
  private val client = UpdateArtifact.client()
  @Volatile private var cancelled = false

  override fun getName() = "PaloAppUpdate"

  override fun getConstants(): MutableMap<String, Any> = mutableMapOf(
    "version" to BuildConfig.VERSION_NAME, "build" to BuildConfig.VERSION_CODE
  )

  init {
    // Keep a completed download across process restarts, but remove it after upgrading.
    worker.execute {
      folder.listFiles()?.filter { it.name.endsWith(".part") ||
        it.name.startsWith(BuildConfig.VERSION_NAME + "-") }?.forEach { it.delete() }
    }
  }

  @Suppress("DEPRECATION")
  private fun verifyPackage(file: File, version: String) {
    val pm = ctx.packageManager
    val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
    val installed = pm.getPackageInfo(ctx.packageName, flags)
    val candidate = pm.getPackageArchiveInfo(file.absolutePath, flags) ?: throw UpdateArtifact.Invalid()
    fun code(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
    fun signers(info: PackageInfo) = (if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners
      else info.signatures)?.toSet().orEmpty()
    val expected = signers(installed)
    if (candidate.packageName != ctx.packageName || candidate.versionName != version ||
      code(candidate) <= code(installed) || candidate.applicationInfo?.minSdkVersion?.let { it > Build.VERSION.SDK_INT } == true ||
      expected.isEmpty() || signers(candidate) != expected) throw UpdateArtifact.Invalid()
  }

  private fun fileFor(update: UpdateArtifact) = File(folder, "${update.version}-${update.sha256}.apk")

  @ReactMethod fun cached(version: String, size: Double, hash: String, promise: Promise) {
    worker.execute {
      try {
        val update = UpdateArtifact(version, size.toLong(), hash)
        val file = fileFor(update)
        update.verifyFile(file)
        verifyPackage(file, version)
        promise.resolve(true)
      } catch (_: Exception) {
        promise.resolve(false)
      }
    }
  }

  @ReactMethod fun download(version: String, size: Double, hash: String, promise: Promise) {
    cancelled = false
    worker.execute {
      val partial = File(folder, "download.part")
      try {
        val update = UpdateArtifact(version, size.toLong(), hash)
        if (!folder.isDirectory && !folder.mkdirs()) throw java.io.IOException()
        folder.listFiles()?.forEach { it.delete() }
        if (folder.usableSpace < update.bytes) {
          promise.reject("SPACE", "端末の空き容量が不足しています。")
          return@execute
        }
        update.download(client, partial) { percent ->
          if (cancelled) throw UpdateArtifact.Cancelled()
          if (ctx.hasActiveReactInstance()) ctx.emitDeviceEvent("PaloUpdateProgress", percent)
        }
        if (cancelled) throw UpdateArtifact.Cancelled()
        val apk = fileFor(update)
        if (!partial.renameTo(apk)) throw java.io.IOException()
        try {
          verifyPackage(apk, version)
          if (cancelled) throw UpdateArtifact.Cancelled()
        } catch (error: Exception) {
          apk.delete()
          throw error
        }
        promise.resolve(null)
      } catch (error: Exception) {
        when {
          cancelled || error is UpdateArtifact.Cancelled -> promise.reject("CANCELLED", "ダウンロードを中止しました。")
          error is UpdateArtifact.Invalid -> promise.reject("INVALID", "公式の更新ファイルと一致しません。")
          else -> promise.reject("DOWNLOAD", "ダウンロードできませんでした。通信状況や空き容量を確認してください。")
        }
      } finally {
        partial.delete()
      }
    }
  }

  @ReactMethod fun cancel() {
    cancelled = true
    client.dispatcher.cancelAll()
  }

  private fun canInstall() = Build.VERSION.SDK_INT < 26 || ctx.packageManager.canRequestPackageInstalls()

  @ReactMethod fun allowed(promise: Promise) { promise.resolve(canInstall()) }

  // Never open an external UI from a background activity or while the recorder is starting/running.
  private fun withScreen(promise: Promise, action: (Activity) -> Unit) {
    ctx.runOnUiQueueThread {
      val activity = ctx.currentActivity
      if (activity == null || ctx.lifecycleState != LifecycleState.RESUMED ||
        PhoneGpsService.active != null || PhoneGpsService.pending != null) {
        promise.reject("BUSY", "記録を終了してから設定画面で再試行してください。")
        return@runOnUiQueueThread
      }
      try {
        action(activity)
      } catch (_: Exception) {
        promise.reject("UNAVAILABLE", "Androidの更新画面を開けません。")
      }
    }
  }

  @ReactMethod fun openSettings(promise: Promise) = withScreen(promise) { activity ->
    if (Build.VERSION.SDK_INT >= 26 && !canInstall()) {
      activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName)))
    }
    promise.resolve(null)
  }

  @ReactMethod fun install(version: String, size: Double, hash: String, promise: Promise) {
    worker.execute {
      try {
        val update = UpdateArtifact(version, size.toLong(), hash)
        val apk = fileFor(update)
        // Cache files can be removed/replaced between download and user confirmation.
        update.verifyFile(apk)
        verifyPackage(apk, version)
        withScreen(promise) { activity ->
          if (!canInstall()) {
            promise.reject("PERMISSION", "このアプリからのインストールを許可してください。")
          } else {
            val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".updates", apk)
            val intent = Intent(Intent.ACTION_VIEW)
              .setDataAndType(uri, "application/vnd.android.package-archive")
              .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.startActivity(intent)
            promise.resolve(null)
          }
        }
      } catch (_: Exception) {
        promise.reject("INVALID", "更新ファイルを確認できません。再度ダウンロードしてください。")
      }
    }
  }

  override fun invalidate() {
    cancel()
    worker.shutdown()
    super.invalidate()
  }
}
