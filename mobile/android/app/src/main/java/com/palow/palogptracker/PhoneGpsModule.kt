package com.palow.palogptracker

import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

// All fixes, reads and deletes use the same FIFO. A read after stop includes the last callback.
internal object PhoneJournal {
  private val writer = Executors.newSingleThreadExecutor()
  private var db: SQLiteDatabase? = null

  private fun database(ctx: Context): SQLiteDatabase {
    db?.let { return it }
    val file = File(ctx.noBackupFilesDir, "phone-gps.db")
    return SQLiteDatabase.openOrCreateDatabase(file, null).also {
      it.execSQL("CREATE TABLE IF NOT EXISTS fixes (session INTEGER, mode TEXT, time INTEGER, point TEXT, PRIMARY KEY(session,time))")
      db = it
    }
  }

  fun append(ctx: Context, session: Long, mode: String, time: Long, json: String, onError: () -> Unit) {
    writer.execute {
      try {
        database(ctx).execSQL("INSERT OR IGNORE INTO fixes VALUES (?,?,?,?)", arrayOf<Any>(session, mode, time, json))
      } catch (e: Exception) {
        onError()
      }
    }
  }

  fun read(ctx: Context, promise: Promise) = writer.execute {
    try {
      val points = JSONArray()
      var session = 0L
      var mode = ""
      database(ctx).rawQuery("SELECT session,mode,point FROM fixes ORDER BY session,time", null).use {
        while (it.moveToNext()) {
          check(session == 0L || session == it.getLong(0)) { "複数の未保存のGPS記録があります" }
          session = it.getLong(0)
          mode = it.getString(1)
          points.put(JSONObject(it.getString(2)))
        }
      }
      promise.resolve(if (session == 0L) null else JSONObject()
        .put("startTime", session).put("mode", mode).put("points", points).toString())
    } catch (e: Exception) {
      promise.reject("GPS_READ", "内蔵GPSの記録を読み込めません", e)
    }
  }

  fun clear(ctx: Context, promise: Promise) = writer.execute {
    try {
      database(ctx).delete("fixes", null, null)
      promise.resolve(null)
    } catch (e: Exception) {
      promise.reject("GPS_CLEAR", "内蔵GPSの一時記録を消去できません", e)
    }
  }
}

class PhoneGpsPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(PhoneGpsModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class PhoneGpsModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "PaloPhoneGps"
  private val main = Handler(Looper.getMainLooper())

  @ReactMethod fun start(session: Double, mode: String, promise: Promise) {
    main.post {
      if (PhoneGpsService.pending != null || PhoneGpsService.active != null) {
        promise.reject("GPS_BUSY", "内蔵GPSは起動中です")
        return@post
      }
      PhoneGpsService.pending = promise
      PhoneGpsService.emit = { data ->
        if (ctx.hasActiveReactInstance()) ctx.emitDeviceEvent("PaloPhoneFix", data)
      }
      try {
        val intent = Intent(ctx, PhoneGpsService::class.java)
          .putExtra("session", session.toLong()).putExtra("mode", mode)
        ContextCompat.startForegroundService(ctx, intent)
        main.postDelayed({
          if (PhoneGpsService.pending === promise) PhoneGpsService.stop("内蔵GPSの起動がタイムアウトしました")
        }, 15000)
      } catch (e: Exception) {
        PhoneGpsService.stop("内蔵GPSを開始できません。位置情報の権限を確認してください")
      }
    }
  }

  @ReactMethod fun stop(promise: Promise) {
    main.post {
      PhoneGpsService.stop("内蔵GPSの起動を中止しました")
      promise.resolve(null)
    }
  }

  @ReactMethod fun read(promise: Promise) { PhoneJournal.read(ctx, promise) }
  @ReactMethod fun clear(promise: Promise) {
    main.post {
      if (PhoneGpsService.active != null || PhoneGpsService.pending != null) {
        promise.reject("GPS_BUSY", "記録中のGPSデータは消去できません")
      } else {
        PhoneJournal.clear(ctx, promise)
      }
    }
  }
}
