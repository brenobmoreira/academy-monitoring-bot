package br.app.shape

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TodayTest {
    private val saoPaulo = ZoneId.of("America/Sao_Paulo")

    @Test fun midnightDoesNotGenerateAnInvalidRange() {
        assertNull(Today.until(Instant.parse("2026-03-03T03:00:00Z"), saoPaulo))
    }

    @Test fun localDateMayDifferFromUtc() {
        val now = Instant.parse("2026-03-03T02:59:59Z")
        val range = requireNotNull(Today.until(now, saoPaulo))
        assertEquals(Instant.parse("2026-03-02T03:00:00Z"), range.start)
        assertEquals(now, range.end)
    }

    @Test fun skippedMidnightStartsAtFirstValidInstant() {
        val range = requireNotNull(Today.until(Instant.parse("2018-11-04T04:00:00Z"), saoPaulo))
        assertEquals(Instant.parse("2018-11-04T03:00:00Z"), range.start)
    }

    @Test fun repeatedHourDoesNotTruncateLongDay() {
        val range = requireNotNull(Today.until(
            Instant.parse("2025-11-03T04:30:00Z"), ZoneId.of("America/New_York")
        ))
        assertEquals(Duration.ofMinutes(1470), Duration.between(range.start, range.end))
    }
}
