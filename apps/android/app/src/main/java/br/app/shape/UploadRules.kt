package br.app.shape

import java.net.URI
import java.nio.ByteBuffer

internal enum class UploadType(val mime: String, vararg val extensions: String) {
    JPEG("image/jpeg", "jpg", "jpeg"),
    PNG("image/png", "png"),
    WEBP("image/webp", "webp"),
    CSV("text/csv", "csv"),
    JSON("application/json", "json");

    val image get() = this != CSV && this != JSON
    val limit get() = (if (image) 16 else 5) * 1024 * 1024

    fun matches(name: String, type: String) =
        name.length in 1..255 && name.none { it.isISOControl() || it == '/' || it == '\\' } &&
            name.substringAfterLast('.', "").lowercase() in extensions &&
            (type == mime || (this == CSV && type in setOf("text/plain", "application/vnd.ms-excel")))

    companion object {
        fun accepted(types: Collection<String>): Set<UploadType> {
            val result = mutableSetOf<UploadType>()
            for (raw in types.flatMap { it.split(',') }) {
                val value = raw.trim().lowercase()
                if (value == "image/*") result.addAll(entries.filter { it.image })
                else result.add(entries.firstOrNull { it.mime == value ||
                    it.extensions.any { ext -> value == ".$ext" } } ?: return emptySet())
            }
            return if (result.any { it.image } && result.any { !it.image }) emptySet() else result
        }
    }
}

internal object UploadRules {
    private const val STORAGE = "com.android.externalstorage.documents"
    private const val DOWNLOADS = "com.android.providers.downloads.documents"
    private const val MEDIA = "com.android.providers.media.documents"

    fun document(uri: String): Boolean {
        val parsed = runCatching { URI(uri) }.getOrNull() ?: return false
        if (parsed.scheme != "content" || parsed.rawAuthority !in setOf(STORAGE, DOWNLOADS, MEDIA) ||
            parsed.rawFragment != null || parsed.rawQuery != null) return false
        val path = parsed.rawPath ?: return false
        if (!path.startsWith("/document/") || '/' in path.removePrefix("/document/")) return false
        val id = parsed.path.removePrefix("/document/")
        if (id.isBlank() || id.any { it.isISOControl() || it == '\\' || it == '%' || it == '\uFFFD' } ||
            id.split('/', ':').any { it == "." || it == ".." } || "//" in id ||
            Regex("(?i)[:/]android/(data|obb)/").containsMatchIn(id)) return false
        return when (parsed.rawAuthority) {
            MEDIA -> Regex("(image|document):[0-9]+").matches(id)
            DOWNLOADS -> Regex("(msf:)?[0-9]+").matches(id) ||
                Regex("raw:/storage/(emulated/[0-9]+|[0-9a-fA-F-]+)/Download/[^:]+").matches(id)
            STORAGE -> Regex("(primary|[0-9a-fA-F-]+):[^/:][^:]*").matches(id)
            else -> false
        }
    }

    fun text(bytes: ByteArray): String? {
        val decoded = runCatching {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString().removePrefix("\uFEFF")
        }.getOrNull() ?: return null
        return decoded.takeIf { it.isNotBlank() && it.none { c -> c.isISOControl() && c !in "\r\n\t" } }
    }

    // The web importer accepts Hevy and Strong exports, including quoted headers and decimal commas.
    fun workoutCsv(text: String): Boolean {
        val header = text.substringBefore('\n')
        if (header.length !in 1..8192 || text.length <= header.length + 1) return false
        val delimiter = if (header.count { it == ';' } > header.count { it == ',' }) ';' else ','
        val columns = header.split(delimiter).map { it.trim().removeSurrounding("\"").lowercase() }.toSet()
        val hevy = columns.containsAll(listOf("title", "start_time", "exercise_title", "reps")) &&
            columns.any { it == "weight_kg" || it == "weight_lbs" }
        val strong = columns.containsAll(listOf("date", "workout name", "exercise name", "set order", "reps")) &&
            columns.any { it in setOf("weight", "weight (kg)", "weight (lb)", "weight (lbs)") }
        return (hevy || strong) && text.indexOf(delimiter, header.length + 1) >= 0
    }
}
