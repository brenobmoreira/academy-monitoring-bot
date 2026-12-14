package br.app.shape

import java.net.URI

internal class ShapeSite(val origin: String) {
    val home = "$origin/shape/?mode=standalone"
    private val host = URI(origin).host
    private val unsafeEncoding = Regex("%(?:2e|2f|5c|25|00)", RegexOption.IGNORE_CASE)

    private fun trustedUri(url: String?): URI? {
        val uri = runCatching { URI(url ?: return null) }.getOrNull() ?: return null
        if (uri.scheme != "https" || !uri.host.equals(host, ignoreCase = true)) return null
        if (!uri.rawAuthority.equals(host, true) && !uri.rawAuthority.equals("$host:443", true)) return null
        return uri
    }

    fun isOrigin(url: String): Boolean {
        val uri = trustedUri(url) ?: return false
        return uri.rawPath in setOf("", "/") && uri.rawQuery == null && uri.rawFragment == null
    }

    fun allows(url: String?, mainFrame: Boolean = true): Boolean {
        val path = trustedUri(url)?.rawPath ?: return false
        if (unsafeEncoding.containsMatchIn(path) || "//" in path ||
            path.split('/').any { it == "." || it == ".." }) return false
        return path.startsWith("/shape/") || (!mainFrame && path.startsWith("/api/"))
    }

    fun acceptsMessage(source: String, mainFrame: Boolean, page: String?) =
        mainFrame && isOrigin(source) && allows(page)
}
