package br.app.shape

internal class RestCommand private constructor(
    val type: String,
    val id: String = "",
    val seconds: Int = 0,
) {
    companion object {
        // Only the flat ASCII subset produced by JSON.stringify for this protocol.
        private val field = Regex("""\s*"(type|id|seconds)"\s*:\s*("[a-zA-Z0-9_-]{1,80}"|[1-9][0-9]{0,2})\s*""")
        private val validId = Regex("""[A-Za-z0-9_-]{16,80}""")

        fun parse(input: String?): RestCommand? {
            if (input == null || input.length > 256) return null
            val json = input.trim()
            if (!json.startsWith('{') || !json.endsWith('}')) return null
            val fields = mutableMapOf<String, String>()
            for (part in json.drop(1).dropLast(1).split(',')) {
                val (key, value) = field.matchEntire(part)?.destructured ?: return null
                if (fields.put(key, value) != null) return null
            }
            val type = fields["type"]?.removeSurrounding("\"") ?: return null
            if (type == "enable" || type == "disable") {
                return if (fields.size == 1) RestCommand(type) else null
            }
            val id = fields["id"]?.removeSurrounding("\"") ?: return null
            if (!validId.matches(id)) return null
            if (type == "cancel" && fields.size == 2) return RestCommand(type, id)
            val seconds = fields["seconds"]?.toIntOrNull() ?: return null
            if (type != "schedule" || seconds !in 1..900) return null
            return RestCommand(type, id, seconds)
        }
    }
}
