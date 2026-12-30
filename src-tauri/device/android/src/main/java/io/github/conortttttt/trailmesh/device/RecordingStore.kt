package io.github.conortttttt.trailmesh.device

import java.io.File

enum class RecordingState { IDLE, RECORDING, PAUSED }

/** One line of the log. Altitude and accuracy are in metres, time in Unix milliseconds. */
data class Fix(
    val time: Long,
    val lat: Double,
    val lng: Double,
    val ele: Double?,
    val accuracy: Float,
    /** Counts the pauses before this fix, so distance is not measured across one. */
    val segment: Int,
)

/**
 * The recording in progress, kept in memory and appended line by line to a file only this app
 * can read. A recording cut short by a crash or an empty battery comes back as paused.
 *
 * Lines: `S <time>` start or resume, `P <time>` pause, `F <time> <lat> <lng> <ele|-> <accuracy>`.
 */
class RecordingStore(private val file: File) {
    private val fixes = ArrayList<Fix>()
    private var segment = -1
    private var recordedMs = 0L
    private var runningSince: Long? = null

    var state = RecordingState.IDLE
        private set
    var startedAt: Long? = null
        private set

    init {
        if (file.exists()) restore()
    }

    @Synchronized
    fun start(now: Long) {
        check(state == RecordingState.IDLE)
        file.parentFile?.mkdirs()
        file.writeText("")
        append("S $now")
        begin(now)
    }

    @Synchronized
    fun resume(now: Long) {
        if (state != RecordingState.PAUSED) return
        append("S $now")
        begin(now)
    }

    @Synchronized
    fun pause(now: Long) {
        if (state != RecordingState.RECORDING) return
        append("P $now")
        end(now)
    }

    @Synchronized
    fun add(time: Long, lat: Double, lng: Double, ele: Double?, accuracy: Float) {
        if (state != RecordingState.RECORDING) return
        val last = fixes.lastOrNull()
        if (last != null && time <= last.time) return
        append("F $time $lat $lng ${ele ?: "-"} $accuracy")
        fixes.add(Fix(time, lat, lng, ele, accuracy, segment))
    }

    @Synchronized
    fun discard() {
        file.delete()
        fixes.clear()
        segment = -1
        recordedMs = 0
        runningSince = null
        startedAt = null
        state = RecordingState.IDLE
    }

    /** Time spent recording, without pauses. */
    @Synchronized
    fun recordedMs(now: Long): Long = recordedMs + (runningSince?.let { maxOf(0, now - it) } ?: 0)

    @Synchronized
    fun fixesFrom(index: Int): List<Fix> =
        if (index >= fixes.size) emptyList() else ArrayList(fixes.subList(maxOf(0, index), fixes.size))

    private fun begin(now: Long) {
        if (startedAt == null) startedAt = now
        segment += 1
        runningSince = now
        state = RecordingState.RECORDING
    }

    private fun end(now: Long) {
        recordedMs = recordedMs(now)
        runningSince = null
        state = RecordingState.PAUSED
    }

    private fun append(line: String) = file.appendText(line + "\n")

    private fun restore() {
        val log = file.readText()
        // The last line is cut short if the phone switched off while writing it. End it, so the
        // next one is not lost with it.
        if (log.isNotEmpty() && !log.endsWith('\n')) file.appendText("\n")
        var lastTime = 0L
        for (line in log.lines()) {
            val part = line.split(' ')
            val time = part.getOrNull(1)?.toLongOrNull() ?: continue
            when (part[0]) {
                "S" -> begin(time)
                "P" -> end(time)
                "F" -> {
                    if (part.size != 6) continue
                    val lat = part[2].toDoubleOrNull() ?: continue
                    val lng = part[3].toDoubleOrNull() ?: continue
                    val accuracy = part[5].toFloatOrNull() ?: continue
                    fixes.add(Fix(time, lat, lng, part[4].toDoubleOrNull(), accuracy, segment))
                }
                else -> continue
            }
            lastTime = time
        }
        if (startedAt == null) {
            discard()
        } else if (state == RecordingState.RECORDING) {
            pause(lastTime)
        }
    }
}
