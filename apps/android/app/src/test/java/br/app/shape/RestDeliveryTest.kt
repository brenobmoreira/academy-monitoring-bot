package br.app.shape

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RestDeliveryTest {
    @Test fun backgroundDeliveryIncludesTheFortiethSecond() {
        assertTrue(RestDelivery.shouldNotify(1000, 1000, false))
        assertTrue(RestDelivery.shouldNotify(1000, 41_000, false))
        assertFalse(RestDelivery.shouldNotify(1000, 41_001, false))
    }

    @Test fun skipsMissingEarlyAndForegroundDeliveries() {
        assertFalse(RestDelivery.shouldNotify(0, 200, false))
        assertFalse(RestDelivery.shouldNotify(1000, 999, false))
        assertFalse(RestDelivery.shouldNotify(1000, 1000, true))
        assertFalse(RestDelivery.shouldNotify(1000, 40_999, true))
    }
}
