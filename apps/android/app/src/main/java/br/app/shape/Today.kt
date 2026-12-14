package br.app.shape

import java.time.Instant
import java.time.ZoneId

internal data class Today(val start: Instant, val end: Instant) {
    companion object {
        // Health Connect requires a nonempty [start, end) interval.
        fun until(now: Instant, zone: ZoneId): Today? {
            val start = now.atZone(zone).toLocalDate().atStartOfDay(zone).toInstant()
            return if (start < now) Today(start, now) else null
        }
    }
}
