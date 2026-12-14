package br.app.shape

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RestCommandTest {
    private val id = "0123456789_-abcd"

    @Test fun simpleCommandsHaveEmptyId() {
        for (type in listOf("enable", "disable")) {
            val command = requireNotNull(RestCommand.parse("""{"type":"$type"}"""))
            assertEquals(type, command.type)
            assertEquals("", command.id)
        }
    }

    @Test fun acceptsBoundsAndAnyKeyOrder() {
        for (seconds in listOf(1, 900)) {
            val key = if (seconds == 1) id else "A".repeat(80)
            val message = """{ "seconds": $seconds, "id": "$key", "type": "schedule" }"""
            val command = requireNotNull(RestCommand.parse(message))
            assertEquals(key, command.id)
            assertEquals(seconds, command.seconds)
            assertEquals("schedule", command.type)
            assertEquals(key, RestCommand.parse("""{"type":"cancel","id":"$key"}""")?.id)
        }
    }

    @Test fun rejectsMalformedAndExtraFields() {
        for (input in listOf(
            null, "", "{}", "[]", "{type:enable}", """{"type":"unknown"}""",
            """{"type":"disable","id":"$id"}""", """{"type":"enable","type":"disable"}""",
            """{"type":"cancel"}""", """{"type":"cancel","id":"$id","seconds":1}""",
            """{"type":"schedule","id":"$id"}""", """{"type":"schedule","seconds":1}""",
            """{"type":"schedule","id":"$id","seconds":1,"text":"hello"}""",
            """{"type":"enable",}""", """{"type":"enable"}""" + " ".repeat(256),
        )) assertNull(input, RestCommand.parse(input))
    }

    @Test fun enforcesOpaqueStringsAndIntegerSeconds() {
        for (bad in listOf("a".repeat(15), "a".repeat(81), "$id'", "$id/", "$id.", "$id ", "${id}ç")) {
            assertNull(RestCommand.parse("""{"type":"cancel","id":"$bad"}"""))
        }
        for (bad in listOf("-1", "0", "901", "01", "1.5", "1e2", "\"5\"", "false", "null", "{}")) {
            assertNull(RestCommand.parse("""{"type":"schedule","id":"$id","seconds":$bad}"""))
        }
    }
}
