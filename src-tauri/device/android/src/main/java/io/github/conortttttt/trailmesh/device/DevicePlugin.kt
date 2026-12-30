package io.github.conortttttt.trailmesh.device

import android.Manifest
import android.app.Activity
import android.content.Context
import android.location.LocationManager
import android.os.Build
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import kotlin.concurrent.thread

@InvokeArg
class StatusArgs {
    /** Return the fixes from this index on, so the UI only fetches what is new. */
    var from: Int = 0
}

/** Rejections carry a fixed code only. */
@TauriPlugin(
    permissions = [
        Permission(
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
            alias = "location",
        ),
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    ],
)
class DevicePlugin(private val activity: Activity) : Plugin(activity) {
    private val store by lazy { RecordingService.store(activity) }

    /** For Rust only: the web UI has no permission to call this. */
    @Command
    fun keystoreSecret(invoke: Invoke) {
        thread {
            try {
                invoke.resolve(JSObject().put("secret", KeystoreSecret(activity).getOrCreate()))
            } catch (_: Exception) {
                invoke.reject("DEVICE_KEY_UNAVAILABLE")
            }
        }
    }

    @Command
    fun startRecording(invoke: Invoke) = begin(invoke)

    @Command
    fun resumeRecording(invoke: Invoke) = begin(invoke)

    @PermissionCallback
    fun afterLocation(invoke: Invoke) {
        if (RecordingService.hasFineLocation(activity)) begin(invoke) else invoke.reject("LOCATION_DENIED")
    }

    @PermissionCallback
    fun afterNotifications(invoke: Invoke) = record(invoke)

    @Command
    fun pauseRecording(invoke: Invoke) {
        store.pause(System.currentTimeMillis())
        RecordingService.update(activity)
        recordingStatus(invoke)
    }

    /** Ends GPS use. The recording stays on the phone until it is discarded. */
    @Command
    fun stopRecording(invoke: Invoke) {
        store.pause(System.currentTimeMillis())
        RecordingService.stop(activity)
        recordingStatus(invoke)
    }

    @Command
    fun discardRecording(invoke: Invoke) {
        RecordingService.stop(activity)
        store.discard()
        invoke.resolve()
    }

    @Command
    fun recordingStatus(invoke: Invoke) {
        val from = invoke.parseArgs(StatusArgs::class.java).from
        val points = JSArray()
        for (fix in store.fixesFrom(from)) {
            val point = JSObject()
                .put("time", fix.time).put("lat", fix.lat).put("lng", fix.lng).put("segment", fix.segment)
            fix.ele?.let { point.put("ele", it) }
            points.put(point)
        }
        val status = JSObject()
            .put("state", store.state.name.lowercase())
            .put("recordedMs", store.recordedMs(System.currentTimeMillis()))
            .put("points", points)
        store.startedAt?.let { status.put("startedAt", it) }
        invoke.resolve(status)
    }

    private fun begin(invoke: Invoke) {
        val locations = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        when {
            !RecordingService.hasFineLocation(activity) ->
                requestPermissionForAlias("location", invoke, "afterLocation")
            !locations.isProviderEnabled(LocationManager.GPS_PROVIDER) -> invoke.reject("LOCATION_OFF")
            Build.VERSION.SDK_INT >= 33 && !askedForNotifications -> {
                // Recording works without it. The notification is then only in the app switcher.
                askedForNotifications = true
                requestPermissionForAlias("notifications", invoke, "afterNotifications")
            }
            else -> record(invoke)
        }
    }

    private fun record(invoke: Invoke) {
        val now = System.currentTimeMillis()
        if (store.state == RecordingState.IDLE) store.start(now) else store.resume(now)
        RecordingService.update(activity)
        recordingStatus(invoke)
    }

    private var askedForNotifications = false
}
