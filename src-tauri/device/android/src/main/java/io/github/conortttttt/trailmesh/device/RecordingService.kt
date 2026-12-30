package io.github.conortttttt.trailmesh.device

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.io.File

/**
 * Records GPS while the screen is off or another app is open. Android shows a notification for as
 * long as it runs. It uses the phone's own GPS directly, not Google Play services.
 */
class RecordingService : Service(), LocationListener {
    private lateinit var store: RecordingStore
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        store = store(this)
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type)
        } catch (_: RuntimeException) {
            // Android refuses when location access was withdrawn or the app is not visible.
            store.pause(System.currentTimeMillis())
            stopSelf()
            return START_NOT_STICKY
        }
        if (store.state == RecordingState.RECORDING) listen() else stopListening()
        return START_NOT_STICKY
    }

    override fun onLocationChanged(location: Location) {
        if (!location.hasAccuracy() || location.accuracy > MAX_ACCURACY_METRES) return
        val ele = when {
            Build.VERSION.SDK_INT >= 34 && location.hasMslAltitude() -> location.mslAltitudeMeters
            location.hasAltitude() -> location.altitude
            else -> null
        }
        store.add(location.time, location.latitude, location.longitude, ele, location.accuracy)
    }

    // Before Android 11 these have no default implementation and crash the app if missing.
    override fun onProviderEnabled(provider: String) = Unit
    override fun onProviderDisabled(provider: String) = Unit

    @Deprecated("Required before Android 10")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit

    override fun onDestroy() {
        stopListening()
        super.onDestroy()
    }

    private fun listen() {
        if (wakeLock != null) return
        if (!hasFineLocation(this)) {
            store.pause(System.currentTimeMillis())
            return
        }
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "trailmesh:recording").apply {
            setReferenceCounted(false)
            acquire(MAX_RECORDING_MS)
        }
        locationManager().requestLocationUpdates(
            LocationManager.GPS_PROVIDER, INTERVAL_MS, 0f, this, Looper.getMainLooper(),
        )
    }

    private fun stopListening() {
        locationManager().removeUpdates(this)
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    private fun locationManager() = getSystemService(Context.LOCATION_SERVICE) as LocationManager

    private fun notification(): Notification {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, getString(R.string.recording_channel), NotificationManager.IMPORTANCE_LOW),
        )
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE)
        }
        val paused = store.state == RecordingState.PAUSED
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_recording)
            .setContentTitle(getString(if (paused) R.string.recording_paused else R.string.recording_active))
            .setContentText(getString(R.string.recording_detail))
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "recording"
        private const val NOTIFICATION_ID = 1
        private const val INTERVAL_MS = 1_000L
        private const val MAX_ACCURACY_METRES = 50f
        private const val MAX_RECORDING_MS = 48L * 60 * 60 * 1000

        private var shared: RecordingStore? = null

        @Synchronized
        fun store(context: Context): RecordingStore = shared
            ?: RecordingStore(File(context.applicationContext.noBackupFilesDir, "recording/current.log"))
                .also { shared = it }

        /** Starts the service, or tells a running one that the state changed. */
        fun update(context: Context) =
            ContextCompat.startForegroundService(context, Intent(context, RecordingService::class.java))

        fun stop(context: Context) {
            context.stopService(Intent(context, RecordingService::class.java))
        }

        fun hasFineLocation(context: Context): Boolean =
            ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
    }
}
