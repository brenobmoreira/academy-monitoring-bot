package br.app.shape

internal class UserGesture {
    var time: Long? = null

    fun consume(now: Long): Boolean {
        val observed = time ?: return false
        time = null
        return now - observed in 0L..2500L
    }
}
