package io.github.conortttttt.trailmesh.device

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RecordingStoreTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val file by lazy { File(folder.root, "recording/current.log") }

    private fun recorded() = RecordingStore(file).apply {
        start(1_000)
        add(2_000, 51.5, -0.1, 12.5, 4f)
        add(3_000, 51.6, -0.1, null, 4f)
        pause(4_000)
        add(5_000, 60.0, 0.0, null, 4f)
        resume(10_000)
        add(11_000, 51.7, -0.1, null, 4f)
    }

    @Test
    fun ignoresPausesAndSeparatesSegments() {
        val store = recorded()
        assertEquals(listOf(0, 0, 1), store.fixesFrom(0).map { it.segment })
        assertEquals(5_000, store.recordedMs(12_000))
        assertEquals(1, store.fixesFrom(2).size)
        assertEquals(0, store.fixesFrom(9).size)
    }

    @Test
    fun comesBackPausedAfterACrash() {
        val before = recorded().fixesFrom(0)
        file.appendText("F 12000 51.8 -0")
        val store = RecordingStore(file)
        assertEquals(RecordingState.PAUSED, store.state)
        assertEquals(before, store.fixesFrom(0))
        assertEquals(1_000L, store.startedAt)
        assertEquals(4_000, store.recordedMs(99_000))
    }

    @Test
    fun canResumeAfterACrashThatCutALine() {
        recorded()
        file.appendText("F 12000 51.8 -0")
        RecordingStore(file).apply {
            resume(20_000)
            add(21_000, 51.9, -0.1, null, 4f)
        }
        val store = RecordingStore(file)
        assertEquals(listOf(0, 0, 1, 2), store.fixesFrom(0).map { it.segment })
        assertEquals(51.9, store.fixesFrom(3).single().lat, 0.0)
    }

    @Test
    fun discardLeavesNothingBehind() {
        val store = recorded()
        store.discard()
        assertFalse(file.exists())
        assertEquals(RecordingState.IDLE, store.state)
        assertNull(store.startedAt)
        assertEquals(RecordingState.IDLE, RecordingStore(file).state)
    }
}
