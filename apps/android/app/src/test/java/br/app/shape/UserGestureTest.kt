package br.app.shape

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UserGestureTest {
    @Test fun requiresOneFreshNativeEventPerRequest() {
        val gesture = UserGesture()
        assertFalse(gesture.consume(100))
        gesture.time = 100
        assertTrue(gesture.consume(2600))
        assertFalse(gesture.consume(2600))
        gesture.time = 100
        assertFalse(gesture.consume(2601))
        gesture.time = 5000
        assertFalse(gesture.consume(4999))
        gesture.time = 6000
        gesture.time = null
        assertFalse(gesture.consume(6001))
    }
}
