package com.palow.palogptracker

import android.annotation.SuppressLint
import android.app.*
import android.content.Intent
import android.location.Location
import android.os.*
import androidx.core.app.NotificationCompat
import com.facebook.react.bridge.Promise
import com.google.android.gms.location.*
import org.json.JSONObject

// A location foreground service owns sampling. No JS timer, headless runtime or BLE connection
// is required to commit a phone fix. Never restart a stopped or killed trip on boot.
class PhoneGpsService : Service() {
  companion object {
    private const val CHANNEL = "palo-phone-gps"
    private const val ID = 1810
    private const val STALE_MS = 60000L
    internal var pending: Promise? = null
    internal var active: PhoneGpsService? = null
    internal var emit: ((String) -> Unit)? = null

    // Accessed only on the main looper, including callbacks from the location client.
    internal fun stop(reason: String) {
      pending?.reject("GPS_START", reason)
      pending = null
      emit = null
      val service = active ?: return
      active = null
      service.detach()
      service.stopForeground(STOP_FOREGROUND_REMOVE)
      service.stopSelf()
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val client by lazy { LocationServices.getFusedLocationProviderClient(this) }
  private var session = 0L
  private var mode = "car"
  private var lastPoint: Location? = null
  private var lastFixAt = 0L
  private var callback: LocationCallback? = null
  private var notice = ""
  private var failedWrite = false

  override fun onBind(intent: Intent?) = null

  private fun show(text: String) {
    val message = if (failedWrite) "内蔵GPSの端末保存に失敗しました" else text
    if (message == notice) return
    notice = message
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setContentTitle("PALO GP Tracker").setContentText(message)
      .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open).build()
    startForeground(ID, notification)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (pending == null || intent == null) {
      if (active == null) stopSelf(startId)
      return START_NOT_STICKY
    }
    active = this
    session = intent.getLongExtra("session", 0)
    mode = intent.getStringExtra("mode") ?: "car"
    try {
      if (Build.VERSION.SDK_INT >= 26) {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
          NotificationChannel(CHANNEL, "走行記録", NotificationManager.IMPORTANCE_LOW))
      }
      show("内蔵GPSの測位待ち")
      lastFixAt = SystemClock.elapsedRealtime()
      subscribe()
      main.postDelayed(watchdog, STALE_MS)
    } catch (e: Exception) {
      stop("内蔵GPSを開始できませんでした")
    }
    return START_NOT_STICKY
  }

  private val watchdog = object : Runnable {
    override fun run() {
      if (active !== this@PhoneGpsService) return
      if (SystemClock.elapsedRealtime() - lastFixAt >= STALE_MS) {
        show("内蔵GPSの受信が途切れています。再取得中…")
        subscribe()
      }
      main.postDelayed(this, STALE_MS)
    }
  }

  private fun detach() {
    main.removeCallbacks(watchdog)
    callback?.let { client.removeLocationUpdates(it) }
    callback = null
  }

  @SuppressLint("MissingPermission")
  private fun subscribe() {
    val listener = object : LocationCallback() {
      override fun onLocationResult(result: LocationResult) {
        if (callback !== this || active !== this@PhoneGpsService) return
        result.locations.forEach { accept(it) }
      }
    }
    callback?.let { client.removeLocationUpdates(it) }
    callback = listener
    // Keep a heartbeat even when parked. Distance filtering happens below.
    val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 3000L)
      .setMinUpdateIntervalMillis(3000L).setMaxUpdateAgeMillis(0L).build()
    try {
      client.requestLocationUpdates(request, listener, Looper.getMainLooper())
        .addOnCompleteListener { task ->
          if (callback !== listener) return@addOnCompleteListener
          if (task.isSuccessful) {
            pending?.resolve(null)
            pending = null
          } else if (pending != null) {
            stop("内蔵GPSを開始できませんでした。位置情報の設定を確認してください")
          }
        }
    } catch (e: SecurityException) {
      if (pending != null) stop("正確な位置情報の許可が必要です")
      else show("内蔵GPSの権限を確認してください")
    }
  }

  private fun accept(loc: Location) {
    if (loc.time < session || !loc.hasAccuracy() || loc.accuracy > 50f || !loc.accuracy.isFinite()) return
    val prev = lastPoint
    if (prev != null && loc.time <= prev.time) return
    lastFixAt = SystemClock.elapsedRealtime()
    main.removeCallbacks(watchdog)
    main.postDelayed(watchdog, STALE_MS)
    show("内蔵GPS受信中")
    val skip = prev != null && loc.distanceTo(prev) < 5f && loc.time - prev.time < 60000L
    if (skip) {
      emit?.invoke(JSONObject().put("session", session).put("heartbeat", loc.time).toString())
      return
    }
    lastPoint = loc
    val data = JSONObject().put("timestamp", loc.time).put("lat", loc.latitude).put("lng", loc.longitude)
      .put("accuracy", loc.accuracy.toDouble()).put("speed", if (loc.hasSpeed() && loc.speed.isFinite()) loc.speed.toDouble() else 0.0)
    if (loc.hasAltitude() && loc.altitude.isFinite()) data.put("alt", loc.altitude)
    PhoneJournal.append(applicationContext, session, mode, loc.time, data.toString()) {
      main.post {
        if (active === this) {
          failedWrite = true
          show("")
          emit?.invoke(JSONObject().put("session", session).put("writeError", true).toString())
        }
      }
    }
    emit?.invoke(data.put("session", session).toString())
  }

  override fun onDestroy() {
    if (active === this) {
      active = null
      pending?.reject("GPS_STOPPED", "GPSサービスが終了しました")
      pending = null
      emit = null
    }
    detach()
    super.onDestroy()
  }
}
